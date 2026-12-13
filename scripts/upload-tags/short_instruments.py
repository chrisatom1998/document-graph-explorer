"""Screen one-shot instrument classifiers on local CPU features, never a test split.

OPENBLAS_NUM_THREADS=1 python scripts/upload-tags/short_instruments.py WORK
Requires note_training_data.py + embed-clap.mjs, the licensed FSD training
sample with train/durations.json (seconds by ID), and valid-hit and tune
eval-tag caches. Outputs in WORK/train-notes are for --short-clip replay only.
"""
import argparse
import csv
import hashlib
import json
from collections import Counter
from importlib.metadata import version
from pathlib import Path

import numpy as np

from train import (CUTOFFS, MODEL, SHORT_CLIP_SECONDS, counts, cpu_rows, digest, encoder,
                   label_tags, read_rows, target_group, validate_splits)
import note_training_data as notes

C_VALUES = (.003, .03, .3, 1.)
# FSD50K includes the Music parent on individual drum hits. Only accept
# unpitched hits with no other instrument or ambiguous source in the clip.
HITS = {'Snare_drum', 'Bass_drum', 'Hi-hat', 'Cymbal', 'Crash_cymbal', 'Tambourine'}
HIT_CONTEXT = HITS | {'Music', 'Musical_instrument', 'Drum', 'Percussion'}
AMBIGUOUS = {'Music', 'Musical_instrument', 'Drum', 'Drum_kit', 'Percussion', 'Mallet_percussion',
             'Keyboard_(musical)', 'Wind_instrument_and_woodwind_instrument', 'Bowed_string_instrument',
             'Brass_instrument', 'Plucked_string_instrument', 'Speech_synthesizer', 'Ringtone', 'Chime',
             'Bell', 'Gong', 'Harp', 'Church_bell', 'Wind_chime', 'Cowbell', 'Piano', 'Organ', 'Flute',
             'Guitar', 'Bass_guitar', 'Electric_guitar', 'Acoustic_guitar', 'Marimba_and_xylophone',
             'Glockenspiel', 'Accordion', 'Harmonica', 'Trumpet', 'Violin_and_fiddle', 'Tabla'}
VOCAL = {'Human_voice', 'Speech', 'Singing', 'Human_group_actions', 'Crowd', 'Cheering', 'Chatter',
         'Gasp', 'Laughter', 'Sigh', 'Breathing', 'Respiratory_sounds', 'Cough', 'Whispering',
         'Crying_and_sobbing', 'Giggle', 'Chuckle_and_chortle', 'Sneeze'}
# A bass hit is an existing, distinct stored head. Preserve it when adding
# the direct synth-bass classifier, and measure their union as displayed.
ALIASES = {'synth bass': {'bass hit', 'bass pluck', 'rubbery bass'}, 'guitar': {'acoustic guitar', 'electric guitar'},
           'strings': {'viola'}, 'mallet instrument': {'xylophone', 'tuned percussion'}, 'organ': {'organ synth'}}


def safe_negative(classes, tag):
    if not classes or tag in label_tags(classes) or (tag == 'voice' and classes & VOCAL):
        return False
    return not classes & AMBIGUOUS or bool(classes & HITS and classes <= HIT_CONTEXT)


def fsd_truth(item, classes, tag):
    """Unmapped labels, including synthesizer, synth bass and flute, have no known positives."""
    key = 'cat:' + tag
    if key not in item['labels']:
        return 0 if safe_negative(classes, tag) else -1
    y = int(tag in label_tags(classes))
    if item['labels'][key] not in (y, 'present' if y else 'absent'):
        raise ValueError('FSD validation labels disagree for ' + item['id'])
    return y


def check_model(model):
    if (model['version'] != 1 or model['kind'] != 'short-clip-heads' or model['blocks'] != ['clapRepeat']
            or model['clapEncoder'] != encoder()['id'] or model['maxSeconds'] != SHORT_CLIP_SECONDS
            or model['eventFeatures'] != 'event-shape-v1'):
        raise ValueError('Incompatible short-clip model')
    mean, std = (np.asarray(model[k], dtype=float) for k in ('mean', 'std'))
    if any(a.shape != (512,) or not np.isfinite(a).all() for a in (mean, std)) or np.any(std <= 0):
        raise ValueError('Invalid short-clip scaling')
    if len({(h['group'], h['label']) for h in model['heads']}) != len(model['heads']):
        raise ValueError('Duplicate short-clip classifier')
    for head in model['heads']:
        if (len(head['weights']) != 512 or not np.isfinite(head['weights']).all()
                or not np.isfinite(head['bias']) or not .5 <= head['threshold'] <= 1):
            raise ValueError('Malformed short-clip classifier')


def features(vectors, model):
    """Match shortClipModel.ts exactly: unit CLAP, then the shipped mean and std."""
    x = np.asarray(vectors, dtype=float)
    if x.ndim != 2 or x.shape[1] != 512 or not np.isfinite(x).all():
        raise ValueError('Expected finite 512-dimensional vectors')
    norm = np.linalg.norm(x, axis=1, keepdims=True)
    if np.any(norm == 0):
        raise ValueError('Zero CLAP vector')
    return (x / (norm + 1e-9) - model['mean']) / model['std']


def validate_notes(training, validation):
    expected = dict(split='train', source=notes.SOURCE, revision=notes.REVISION,
                    encoder=encoder(), license=notes.LICENSE, seed=notes.SEED)
    if any(training.get(key) != value for key, value in expected.items()):
        raise ValueError('Unexpected NSynth train provenance')
    train, val = training['items'], validation['items']
    if {i['artist'] for i in train} & {i['artist'] for i in val}:
        raise ValueError('NSynth instruments overlap')
    seen = set()
    for part, rows in [('train', train), ('valid', val)]:
        for item in rows:
            artist = item['artist']
            if item['id'] in seen or not item['id'].startswith(f'nsynth:{part}-hit-{artist}-'):
                raise ValueError('Duplicate or unexpected NSynth ID')
            seen.add(item['id'])
            if part == 'train' and (item['license'] != notes.LICENSE or item['seconds'] not in notes.DURATIONS
                                    or item['instrument'] != artist or notes.reserved(artist)):
                raise ValueError('Invalid, unlicensed or reserved training note')
            family, source, _ = artist.rsplit('_', 2)
            expected_labels = notes.nsynth_labels(family, source)
            if any(item['labels'].get('cat:' + t) != int(t in expected_labels) for t in notes.TAGS):
                raise ValueError('Incorrect NSynth label for ' + item['id'])


def validation_cache(work, name, items, model):
    if name not in ('valid-hit', 'tune'):
        raise ValueError('Only dev validation caches are accepted')
    cache = cpu_rows(work, name)
    if len(items) != len(cache) or set(cache) != {i['id'] for i in items}:
        raise ValueError('Incomplete or stale validation cache')
    subset, vectors, audible = [], [], []
    for item in items:
        row = cache[item['id']]
        if row['group'] != item['artist'] or row['clapAudio'] != 'file' or not 0 < row['duration'] < float('inf'):
            raise ValueError('Unexpected validation group, audio or duration')
        if row['duration'] > SHORT_CLIP_SECONDS and name == 'tune':
            continue
        if (row['duration'] > SHORT_CLIP_SECONDS or len(row['clap']) != 1 or row['clap'][0]['start'] != 0
                or abs(row['clap'][0]['end'] - row['duration']) > 1e-6):
            raise ValueError('Expected a whole-file one-shot')
        subset.append(item)
        vector = row['clap'][0]['embedding']
        audible.append(vector is not None)
        if vector is not None:
            vectors.append(vector)
    # A silent validation clip still counts as a miss if annotated positive.
    x = np.zeros((len(subset), 512))
    x[audible] = features(vectors, model)
    return subset, x, np.array(audible)


def load(work, model):
    def read(name):
        return json.loads((work / name).read_text())

    notes_train, notes_val = read('train-notes/items.json'), read('valid-hit/valid-hit.json')
    validate_notes(notes_train, notes_val)
    fsd_train, fsd_val = read('train/items.json'), read('tune/tune.json')
    with (work / 'meta/dev.csv').open() as f:
        rows = {'fsd50k-dev:' + r['fname']: r for r in csv.DictReader(f)}
    validate_splits(fsd_train, fsd_val, {k: r['split'] for k, r in rows.items()})
    durations = read('train/durations.json')
    if (set(durations) != {i['id'] for i in fsd_train['items']}
            or any(not 0 < d < float('inf') for d in durations.values())):
        raise ValueError('Invalid training durations')
    real = [i for i in fsd_train['items'] if durations[i['id']] <= SHORT_CLIP_SECONDS]
    notes_fit = notes_train['items']
    a = read_rows([work / 'train-notes/embeddings.jsonl'])
    b = read_rows([work / 'train/embeddings.jsonl'])
    if set(a) != {i['id'] for i in notes_fit} or any(i['id'] not in b for i in real):
        raise ValueError('Missing or stale training features')
    x = features([a[i['id']]['embedding'] for i in notes_fit] + [b[i['id']]['embedding'] for i in real], model)
    val, xn, an = validation_cache(work, 'valid-hit', notes_val['items'], model)
    check, xf, af = validation_cache(work, 'tune', fsd_val['items'], model)
    z, audible = np.vstack([xn, xf]), np.r_[an, af]
    if {v.tobytes() for v in x} & {v.tobytes() for v in z[audible]}:
        raise ValueError('Matching training and validation features')
    classes = {i['id']: set(rows[i['id']]['labels'].split(',')) for i in real + check}
    return notes_fit, real, val, check, classes, x, z, audible


def probabilities(head, z, audible):
    logit = z @ head['weights'] + head['bias']
    return np.where(audible, 1 / (1 + np.exp(-np.clip(logit, -35, 35))), 0.)


def metrics(y, groups, pred):
    n = len(groups)
    ns, fs = y[:n], y[n:]
    ns_pred, fs_pred = pred[:n], pred[n:]
    note = counts(ns == 1, ns_pred)
    note['instruments'] = len(set(groups[(ns == 1) & ns_pred]))
    known = fs >= 0
    real = counts(fs[known] == 1, fs_pred[known])
    real.update(negatives=int((fs == 0).sum()), unknown=int((~known).sum()),
                unknownHits=int((~known & fs_pred).sum()))
    real['falsePositiveRate'] = real['fp'] / real['negatives'] if real['negatives'] else None
    if not np.any(fs == 1):
        real.update(recall=None, f1=None, precision=None)
    return dict(nsynth=note, fsd=real)


def screen(y, groups, pred, prior, aliases):
    direct = metrics(y, groups, pred)
    combined = metrics(y, groups, pred | aliases) if aliases.any() else direct
    notes_y = y[:len(groups)]
    reasons = []
    if min(direct['nsynth']['precision'], combined['nsynth']['precision']) < .75:
        reasons.append('precision')
    if direct['nsynth']['recall'] < .30 or combined['nsynth']['tp'] < prior['nsynth']['tp']:
        reasons.append('note recall')
    if direct['nsynth']['tp'] < 8:
        reasons.append('support')
    if direct['nsynth']['instruments'] < min(2, len(set(groups[notes_y == 1]))):
        reasons.append('instrument coverage')
    if combined['fsd']['tp'] < prior['fsd']['tp']:
        reasons.append('FSD recall')
    if not combined['fsd']['negatives'] or combined['fsd']['fp'] * 100 > combined['fsd']['negatives']:
        reasons.append('FSD false alarms')
    result = dict(**direct, eligible=not reasons, reasons=reasons)
    if aliases.any():
        result['withAliases'] = combined
    return result


def order(row):
    return (row['eligible'], row['nsynth']['f1'], -row['fsd']['fp'], row['nsynth']['precision'],
            -row['C'], row['threshold'])


def train_head(tag, x, targets, z, audible, truth, groups, model):
    from sklearn.linear_model import LogisticRegression

    group = target_group(tag)
    prior_pred, aliases = np.zeros((2, len(z)), dtype=bool)
    previous = None
    for h in model['heads']:
        if (h['group'], h['label']) == (group, tag):
            previous = h
            prior_pred |= probabilities(h, z, audible) >= h['threshold']
        elif h['label'] in ALIASES.get(tag, set()):
            aliases |= probabilities(h, z, audible) >= h['threshold']
    prior = metrics(truth, groups, prior_pred | aliases)
    trials, fitted = [], {}
    if min(targets.sum(), (~targets).sum()) < 15:
        raise ValueError('Insufficient training support for ' + tag)
    for c in C_VALUES:
        clf = LogisticRegression(C=c, solver='lbfgs', class_weight='balanced', tol=1e-7, max_iter=1500).fit(x, targets)
        if clf.n_iter_.max() >= 1500:
            raise ValueError('Training did not converge for ' + tag)
        head = dict(group=group, label=tag, weights=np.round(clf.coef_[0], 7).tolist(),
                    bias=float(round(clf.intercept_[0], 7)))
        p = probabilities(head, z, audible)
        fitted[c] = head
        for cutoff in CUTOFFS:
            trials.append(dict(C=c, threshold=cutoff, **screen(truth, groups, p >= cutoff, prior, aliases)))
    best = max(trials, key=order)
    accepted = best['eligible']
    candidate = dict(fitted[best['C']], threshold=best['threshold']) if accepted else None
    if candidate and (best['nsynth']['recall'] < .50 or (previous and previous.get('maybe'))):
        candidate['maybe'] = True
    report = dict(prior=prior, best=best if accepted else None, topTrial=best,
                  passing=sum(t['eligible'] for t in trials),
                  rejectedBy=dict(Counter(reason for t in trials for reason in t['reasons'])))
    return candidate, report, trials


def merged(model, heads):
    current = {(h['group'], h['label']): h for h in model['heads']}
    current.update({(h['group'], h['label']): h for h in heads})
    return {**model, 'heads': list(current.values()), 'revision': model['revision'] + '+instrument-dev-candidate'}


def fit(work, base):
    model = json.loads(base.read_text())
    check_model(model)
    training, real, val, check, classes, x, z, audible = load(work, model)
    groups = np.array([i['artist'] for i in val])
    heads, results, trials = [], {}, {}
    for tag in notes.TAGS:
        key = 'cat:' + tag
        negatives = [safe_negative(classes[i['id']], tag) for i in real]
        selected = np.r_[np.ones(len(training), dtype=bool), negatives]
        targets = np.array([i['labels'][key] for i in training] + [0] * sum(negatives), dtype=bool)
        truth = np.array([i['labels'][key] for i in val] + [fsd_truth(i, classes[i['id']], tag) for i in check])
        head, row, trials[tag] = train_head(tag, x[selected], targets, z, audible, truth, groups, model)
        results[tag] = dict(row, trainPositives=int(targets.sum()), trainFsdNegatives=sum(negatives),
                            validationInstruments=len(set(groups[truth[:len(val)] == 1])))
        if head:
            heads.append(head)
        print(tag, 'passed' if head else row['topTrial']['reasons'], flush=True)
    out = work / 'train-notes'
    candidate = merged(model, heads)
    check_model(candidate)
    identity = hashlib.sha256()
    for matrix in (x, z, audible):
        identity.update(matrix.tobytes())
    source = dict(encoder=encoder(), baseSha256=hashlib.sha256(base.read_bytes()).hexdigest(),
                  nsynth=notes.REVISION, fsd=json.loads((work / 'train/items.json').read_text())['revision'],
                  trainingNotes=len(training), availableShortFsd=len(real), validationNotes=len(val), validationFsd=len(check),
                  trainingInstruments=len({i['artist'] for i in training}), validationInstruments=len(set(groups)),
                  featuresSha256=identity.hexdigest(),
                  inputIdsSha256=digest([i['id'] for i in training + real + val + check]),
                  packages={p: version(p) for p in ('numpy', 'scipy', 'scikit-learn')})
    for name, value in [('short-clip', candidate), ('candidates', heads), ('results', results),
                        ('trials', trials)]:
        (out / (name + '.json')).write_text(json.dumps(value, indent=2 if name == 'results' else None) + '\n')
    source['candidatesSha256'] = hashlib.sha256((out / 'candidates.json').read_bytes()).hexdigest()
    (out / 'provenance.json').write_text(json.dumps(source, indent=2) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--base', type=Path, default=MODEL / 'short-clip.json')
    args = parser.parse_args()
    fit(args.work, args.base)
