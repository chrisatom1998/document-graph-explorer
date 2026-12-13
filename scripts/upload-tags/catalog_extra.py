"""Fresh-uploader Freesound controls for less common DJ labels.

Run after catalog_freesound.py and the independent reference manifest.
Put the pinned metadata in WORK/meta/freesound_parquet.parquet. Keep the
resulting WORK/catalog-extra directory private. Only aggregate scores are
published. Descriptive tags and titles supply weak positives. The absence
of a word makes no statement about the audio. Do not fit or tune on this set.
Recordings of at most 30 seconds take precedence. Only if a target is still
missing from a partition, including its other references, use one flagged
30-second excerpt. The uploader may have described a different passage.

python scripts/upload-tags/catalog_extra.py WORK
python scripts/upload-tags/catalog_extra.py WORK --download
"""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
import subprocess
import tempfile
from threading import Lock
import time
from urllib.parse import quote

from catalog_freesound import (EXCLUSIONS, PRIOR_PCM, SECONDS, SPLITS, TRANSFER_PCM, VOCAB, artist,
                               collect_one, digest, item, load, prior_pcm, protected, rank, sha, verify, vocabulary, write)

SOURCE = 'https://huggingface.co/datasets/Chr0my/freesound.org/tree/5c427d91b3d6a7624941149ece874850b222c838'
META = 'fdc81269e2ddcf0bffffc05f01c55509d9c772f43b90f6d96fac325f9facdc8d'
COUNTS = 'c44f6e92d74e2f25539d206d87c362fd095184c97eec9b85065ec314824264c2'
REFERENCES = '93aac29d1683298baa7b7ece04a49af2e61f1f74ff5f8f6c2b24e2749d9e3622'
PLAN = 'bc442f1d3d7c4982ec6ab70de2350ec8f31990d92cc2bcc23ffbbf7360ac1e2a'
SEED = 'dge-creator-extra-v1'
PER_LABEL = 12
MAX_PER_SPLIT = 550
MAX_PER_AUTHOR_LABEL = 4
BYTE_LIMIT = 880_000_000
LICENCE = re.compile(r'https?://creativecommons\.org/(?:publicdomain/zero/1\.0|licenses/by/[34]\.0)/?')
PAGE_LOCK = Lock()

# Exact phrases, drawing on scripts/freesound-extra-terms.json. Avoid broad
# terms such as "fm", "dirty", "chipmunk", "wood", "ride", "hum" or "chorus".
# In particular, the name of a physical object need not describe its timbre.
TERMS = {
    'violin / fiddle': 'violin|fiddle', 'cello': 'cello|violoncello', 'saxophone': 'saxophone|alto sax|tenor sax',
    'clarinet': 'clarinet|clarinette', 'oboe': 'oboe|hautbois', 'bassoon': 'bassoon|basson|fagott',
    'double bass': 'double bass|contrabass|upright bass|kontrabass',
    'harmonica': 'harmonica|mouth organ', 'banjo': 'banjo', 'ukulele': 'ukulele|ukelele',
    'sitar': 'sitar', 'mandolin': 'mandolin|mandoline',
    'steel guitar': 'steel guitar|pedal steel|lap steel|dobro|slide guitar|slideguitar|slideguitarriff',
    'marimba': 'marimba', 'vibraphone': 'vibraphone|vibra harp',
    'steel drum': 'steelpan|steeldrum|steel pan|steel drums|steel drum',
    'glockenspiel': 'glockenspiel', 'kalimba': 'kalimba|thumb piano|mbira',
    'jaw harp': 'jaw harp|jawharp|jew harp|jews harp|jewsharp|mouth harp|khomus|jaws harp|dan moi',
    'waterphone': 'waterphone|water phone',
    'singing bowl': 'singing bowl|singing bowls|tibetan bowl|tibetan bowls|tibetan singing bowl|singingbowl',
    'vocal chops': 'vocal chop|vocal chops|chopped vocal|chopped vocals|vocal cut|vox chop',
    'chops': 'sample chop|sample chops|chopped sample',
    'vocal phrase': 'vocal phrase|vocal line|vocal loop|vocal hook|vox loop|sung phrase|singing loop|vocal melody',
    'vocal chant': 'vocal chant|chanting|chant|mantra chant',
    'vocal ad-lib': 'vocal adlib|vocal ad lib|adlibs|ad libs|rap adlib',
    'vocal hum': 'vocal hum|humming voice|humming melody|vocal humming|humming vocals|vowel|vowels',
    'choir': 'choir|choirs|choral|vocal harmony|harmony vocals|choir pad',
    'beatbox': 'beatbox|beatboxing|beat box|beat boxing|vocal percussion',
    'vocoder vocal': 'vocoder|vocoded|vocoded voice',
    'pitched vocal': 'pitched vocal|pitched vocals|pitch shifted voice|pitch shifted vocal|pitched voice|helium voice|pitched up vocals|voxpitch|vocal chop pitch shift',
    'female vocal': 'female voice|female voices|female vocal|female vocals|female singing|female vox',
    'male vocal': 'male voice|male voices|male vocal|male vocals|male singing|male vox',
    'acapella': 'a cappella|a capella|acapella|acappella|accapella|acapellas',
    'synth pluck': 'synth pluck|synth plucks|pluck synth|plucky synth',
    'atmospheric pad': 'synth pad|synth pads|synthpad|atmospheric pad|ambient pad|ambient drone|synth drone',
    'synth lead': 'synth lead|lead synth|synthlead|trance lead|saw lead|square lead|trap lead',
    'vocal-like synth': 'vocal synth|vocal like synth|formant synth|voice synth|vowel synth|speak and spell',
    'synth arpeggio': 'synth arp|synth arpeggio|arpeggiator|arpegiator|synth sequence',
    'synth chord': 'synth chord|synth chords|chord stab|chord stabs',
    'supersaw': 'supersaw|super saw|super saws|supersaws|detuned saws|detuned saw',
    'acid synth': 'acid synth|acid bass|tb 303|tb303|acid line|acid bassline|roland 303',
    'brass synth': 'synth brass|brass synth|synthbrass',
    'string synth': 'synth strings|string synth|string synthesizer|solina',
    'chiptune synth': 'chiptune|chip tune|chiptunes|chip music|8 bit synth|8bit synth',
    'fm synth': 'fm synth|fm synthesis|fm synthesizer|fm synths|fm bass|frequency modulation synthesis|dx7',
    'sub bass': 'subbass|sub bass|sub bassline|808 sub',
    'reese bass': 'reese bass|reesebass|reese bassline',
    'wobble bass': 'wobble bass|wobbly bass|wobbling bass|wobblebass|wub bass',
    'bass growl': 'bass growl|growl bass|growling bass|growlbass',
    '808 bass': '808 bass|808bass|808 sub|808 bassline',
    'foghorn bass': 'foghorn bass|fog horn bass',
    'ride cymbal': 'ride cymbal|ride cymbals|ride bell|ridecymbal',
    'rimshot': 'rimshot|rim shot|rim click|rimclick',
    'conga': 'conga|congas', 'bongo': 'bongo|bongos',
    'cowbell': 'cowbell|cow bell', 'clave': 'claves|wood block|woodblock|temple block|wooden block',
    'drum loop': 'drum loop|drums loop|drum loops|drumloop|drumloops|drum groove',
    'percussion loop': 'percussion loop|perc loop|shaker loop|shaker groove',
    'breakbeat': 'breakbeat|breakbeats|break beat|drum break|amen break',
    'drum fill': 'drum fill|drumfill|drum fills|tom fill|snare fill',
    'snare roll': 'snare roll|snare rolls|snare drum roll|snareroll',
    'top loop': 'hat loop|hats loop|top loop|tops loop|hi hat loop|hihat loop|high hat loop',
    'reverse cymbal': 'reverse cymbal|reversed cymbal|cymbal reverse|reverse crash|reversed crash',
    'sub drop': 'sub drop|subdrop|bass drop|808 drop|sub boom',
    'air horn': 'air horn|airhorn|air horns|stadium horn',
    'record stop': 'record stop|tape stop|vinyl stop|turntable stop|tapestop',
    'vinyl crackle': 'vinyl crackle|vinyl noise|record crackle|record noise|vinyl hiss',
    'static noise': 'static noise|white noise|radio static|tv static|television static|radio interference',
    'clock': 'clock ticking|clock tick|alarm clock|ticking clock|cuckoo clock',
    'chimes': 'wind chimes|windchimes|chimes',
    'cat meow': 'meow|meowing|miaow|cat meow|meows|miau',
    'knock': 'knock|knocking|door knock|door knocks|knocking door',
    'phone ring': 'phone ring|phone ringing|telephone ring|telephone ringing|ringtone|ring tone',
    'vocal shush': 'shush|shushing|shh|shhh|shhhh|shhhhh',
    'airy': 'airy|breathy', 'gritty': 'gritty|gritty texture', 'hollow': 'hollow tone|hollow sound',
    'nasal': 'nasal tone|nasal voice|nasally', 'woody': 'woody tone|woody sound',
    'glassy': 'glassy|glassy sound', 'sustained': 'sustained|sustained note|sustained tone',
    'swelling': 'swell|swelling|swells|crescendo', 'staccato': 'staccato',
    'rhythmic': 'rhythmic', 'pulsing': 'pulsing|pulsating|pulsation|pulsed tone',
    'syncopated': 'syncopated|syncopation|syncopated rhythm',
    'rolling': 'drum roll|drumroll|snare roll|rolling rhythm|rolling beat',
    'wobbling': 'wobbling bass|wobble bass|wobbling synth|wobble synth|vibrato',
    'bitcrushed': 'bitcrush|bitcrusher|bitcrushed|bit crush|bit crushing|bitcrushing|bit crusher',
}

# Additional descriptive tags with explicit musical or voice context. Require
# all token groups on the same recording. No substring or fuzzy matching.
SYNTH = 'synth synths synthesizer synthesiser synthesis synthpad analogsynth synth1 softsynth waveterm wavesimd'
DRUM = 'drum drums drumkit drumloop percussion percussionist percussive cymbal cymbals'
VOICE = 'voice vocal vocals singer singing vox speech spoken'
MUSIC = SYNTH + ' note tone music guitar piano bass keys keyboard atmosphere pad musical'
CONTEXT = {
    'tabla': ('tabla tablas', DRUM + ' indian hindustani'),
    'shaker': ('shaker shakers', DRUM + ' rhythm loop'),
    'ride cymbal': ('ride', DRUM),
    'top loop': ('loop loops', 'hihat hihats hats'),
    'drum loop': ('loop loops', 'drum drums drumkit'),
    'percussion loop': ('loop loops', 'percussion shakers shaker'),
    'vocal hum': ('humming hummed', VOICE),
    'vocal phrase': ('phrase phrases melody loop', VOICE),
    'vocal ad-lib': ('adlib adlibs', VOICE),
    'female vocal': ('female', VOICE),
    'male vocal': ('male', VOICE),
    'vocal chops': ('chopped chops chop', VOICE),
    'pitched vocal': ('pitchshift pitchshifted', VOICE),
    'synth pluck': ('pluck plucky plucks', SYNTH),
    'atmospheric pad': ('pad pads', SYNTH + ' atmospheric ambient drone'),
    'synth lead': ('lead leads', SYNTH),
    'synth chord': ('chord chords', SYNTH),
    'synth arpeggio': ('arp arpeggio arpeggiated arpeggios', SYNTH),
    'brass synth': ('brass', SYNTH),
    'string synth': ('strings', SYNTH),
    'fm synth': ('fm', SYNTH),
    'acid synth': ('acid', SYNTH + ' tb303 303'),
    'vocal-like synth': ('formant vowel vowels', SYNTH),
    'chiptune synth': ('8bit 8bits', SYNTH),
    'wobble bass': ('wobble wobbling wobbly wubs', 'bass bassline subbass'),
    'bass growl': ('growl growls growling', 'bass bassline subbass'),
    '808 bass': ('808', 'bass subbass bassline'),
    'reese bass': ('reese', 'bass bassline subbass'),
    'foghorn bass': ('foghorn', 'bass bassline subbass'),
    'vinyl crackle': ('vinyl', 'crackle crackling hiss'),
    'gritty': ('dirty', SYNTH + ' distorted distortion'),
    'warm': ('warm mellow', MUSIC), 'smooth': ('smooth', MUSIC),
    'hollow': ('hollow', MUSIC + ' resonant strike hit knock pipe'),
    'nasal': ('nasal', VOICE + ' ' + MUSIC), 'woody': ('woody', MUSIC + ' percussive percussion knock'),
    'rolling': ('rolling', DRUM + ' rhythm'),
    'pulsing': ('pulse pulses', MUSIC),
    'wobbling': ('wobble wobbling wobbly', MUSIC),
}


def words(text):
    return re.findall(r'[^\W_]+', (text or '').casefold().replace("'", '').replace('’', ''))


def make_matcher():
    keys = defaultdict(list)
    for tag, terms in TERMS.items():
        for term in terms.split('|'):
            keys[term].append(tag)
    context = {tag: [set(g.split()) for g in groups] for tag, groups in CONTEXT.items()}
    max_words = max(len(k.split()) for k in keys)

    def match(title, raw_tags):
        tags = [words(part) for part in (raw_tags or '').split(',')]
        title_tokens = words(title)
        tokens = set(title_tokens).union(*tags)
        if tokens.intersection(['not', 'without', 'fake', 'imitating']):
            return {}
        # "Oh no" identifies a spoken phrase. Other negations can reverse
        # the meaning of a phrase such as "no bass".
        if 'no' in tokens and any(token == 'no' and (i == 0 or group[i - 1] != 'oh')
                                  for group in [title_tokens, *tags] for i, token in enumerate(group)):
            return {}
        hits = {}
        for i in range(len(title_tokens)):
            for j in range(i + 1, min(i + max_words, len(title_tokens)) + 1):
                term = ' '.join(title_tokens[i:j])
                for current in keys.get(term, []):
                    hits[current] = 'title:' + term
        for sample in tags:
            term = ' '.join(sample)
            for current in keys.get(term, []):
                hits[current] = 'tag:' + term
        for tag, groups in context.items():
            if tag not in hits and all(group & tokens for group in groups):
                hits[tag] = 'context:' + '+'.join(min(group & tokens) for group in groups)
        # Avoid common non-musical senses and several misleading compounds.
        if tokens & {'cooking', 'salt', 'pepper', 'cocktail'}:
            hits.pop('shaker', None)
        if tokens & {'female', 'male'} == {'female', 'male'}:
            hits.pop('female vocal', None)
            hits.pop('male vocal', None)
        if {'pitch', 'shift'} <= tokens and tokens.intersection(VOICE.split()):
            hits['pitched vocal'] = 'context:pitch+shift+voice'
        if tokens.intersection(['kick', 'drum', 'drums']) and '808 bass' in hits and hits['808 bass'].startswith('context:'):
            hits.pop('808 bass')
        if 'kick' in tokens and not tokens.intersection(['loop', 'loops', 'breakbeat', 'breakbeats']):
            hits.pop('breakbeat', None)
        if 'vocal' in tokens and tokens.intersection(['wavesimd', 'waveterm']):
            # A looped wavetable patch describes a synthesized voice.
            hits.pop('vocal phrase', None)
            hits['vocal-like synth'] = 'context:vocal+wavetable synth'
        if 'up' in tokens or 'ups' in tokens:
            hits.pop('warm', None)
        if tokens & {'engine', 'motor', 'electricity', 'hum', 'refrigerator'}:
            hits.pop('vocal hum', None)
        if tokens & {'animals', 'bird', 'birds', 'birdsong', 'parrot'} or (
            'african' in tokens and tokens.intersection(['grey', 'gray'])
        ):
            hits.pop('vocal phrase', None)
        if 'bass' in tokens and hits.get('vocal phrase', '').startswith('context:loop+'):
            hits.pop('vocal phrase', None)
        if tokens & {'monster', 'creature', 'animal', 'dog'}:
            hits.pop('bass growl', None)
        if tokens & {'elastic', 'rubberband'}:
            hits.pop('wobble bass', None)
            hits.pop('wobbling', None)
        return hits
    return match


def supports(work):
    counts = load(work / 'catalog-freesound/counts.json', COUNTS)
    refs = load(work / 'catalog-references/items.json', REFERENCES)
    existing = {s: Counter(counts[s]) for s in SPLITS}
    for row in refs:
        if row['localOnly']:
            continue
        existing[row['split']].update(key.split(':', 1)[1] for key, value in row['labels'].items() if value == 1)
    merged, _ = vocabulary(work)
    targets = set(TERMS) | set(CONTEXT)
    verify(targets <= set(merged.values()), 'Non-catalog target')
    return existing, targets


def candidates(work, targets):
    import pyarrow.parquet as pq

    path = work / 'meta/freesound_parquet.parquet'
    verify(sha(path.read_bytes()) == META, 'Unexpected Freesound metadata')
    exclusion = load(work / 'catalog-freesound/exclusions.json', EXCLUSIONS)
    blocked = set(exclusion['ids'])
    previous = set(exclusion['artists'])
    matcher, names, rows = make_matcher(), {}, []
    columns = ['id', 'username', 'title', 'tags:']
    for batch in pq.ParquetFile(path).iter_batches(batch_size=4096, columns=columns, use_threads=False):
        values = batch.to_pydict()
        for key, name, title, tags in zip(*(values[k] for k in columns)):
            author = artist(name or '')
            if not author or author in previous or str(key) in blocked:
                continue
            if name not in names:
                names[name] = protected(name)
            if not names[name]:
                continue
            matches = matcher(title, tags)
            if matches.keys() & targets:
                verify(str(key).isdigit() and int(key) > 0, 'Invalid public ID')
                rows.append(dict(id=str(key), username=name, artist=author, protected=True, title=title,
                                 url=f'https://freesound.org/people/{quote(name, safe="")}/sounds/{key}/',
                                 labels=sorted(matches), evidence=matches))
    verify(len({r['id'] for r in rows}) == len(rows), 'Duplicate ID')
    return rows


def divide(rows, existing):
    """Prioritize missing labels by number of distinct recording creators."""
    by_user = defaultdict(set)
    for r in rows:
        by_user[r['artist']].update(r['labels'])
    authors = Counter(t for tags in by_user.values() for t in tags)
    counts = {s: existing[s].copy() for s in SPLITS}
    sizes = Counter()
    assignment = {}
    for user in sorted(by_user, key=lambda u: (min(authors[t] for t in by_user[u]), rank(SEED, u))):
        def priority(s):
            deficit = sum((PER_LABEL - min(PER_LABEL, counts[s][t])) / authors[t] for t in sorted(by_user[user]))
            # If a name has only one available creator, reserve that creator
            # for an unseen test when test evidence is missing.
            missing = sum(authors[t] == 1 and not counts[s][t] for t in by_user[user])
            return -missing, s == 'dev' and missing > 0, -deficit, sizes[s], rank(SEED, user, s)
        split = min(SPLITS, key=priority)
        assignment[user] = split
        counts[split].update(by_user[user])
        sizes[split] += 1
    return {s: [r for r in rows if assignment[r['artist']] == s] for s in SPLITS}


def select(rows, base, attempted=(), accepted=()):
    pool = defaultdict(list)
    for row in rows:
        if row['id'] not in attempted:
            for tag in row['labels']:
                pool[tag].append(row)
    counts, seen, by_user = base.copy(), set(), Counter()
    artists = defaultdict(Counter)

    def add(row):
        counts.update(row['labels'])
        seen.add(row['id'])
        by_user[row['artist']] += 1
        for tag in row['labels']:
            artists[tag][row['artist']] += 1

    for row in accepted:
        add(row)
    pending = []
    for level in range(1, PER_LABEL + 1):
        for tag in sorted(pool, key=lambda t: (len(pool[t]), t)):
            if counts[tag] >= level or len(seen) >= MAX_PER_SPLIT:
                continue
            choices = [r for r in pool[tag] if r['id'] not in seen
                       and all(artists[t][r['artist']] < MAX_PER_AUTHOR_LABEL for t in r['labels'])]
            if not choices:
                continue

            def priority(r):
                author = r['artist']
                source = r['evidence'][tag].split(':')[0]
                return (artists[tag][author], by_user[author], ['tag', 'title', 'context'].index(source),
                        -sum(counts[t] < level for t in r['labels']), rank(SEED, tag, r['id']))

            row = min(choices, key=priority)
            add(row)
            pending.append(row)
    return pending


def plan(work):
    base, targets = supports(work)
    rows = candidates(work, targets)
    assigned = divide(rows, base)
    initial = {s: select(assigned[s], base[s]) for s in SPLITS}
    choices = dict(candidates=digest(assigned), initial=initial)
    directory = work / 'catalog-extra'
    directory.mkdir(exist_ok=True)
    verify(digest(choices) == PLAN, 'Changed candidate set or split')
    print('Selection', digest(choices), flush=True)
    write(directory / 'plan.json', choices)
    for name, data in [('all', rows), *initial.items()]:
        print(name, len(data), 'candidates from', len({r['artist'] for r in data}), 'artists,',
              len({t for r in data for t in r['labels']}), 'labels', flush=True)
    return assigned, initial, base


def inspect_page(key, page, excerpt=False):
    """Reject mismatched audio IDs, ambiguous licences and unrequested excerpts."""
    licences = set(re.findall(r'https?://creativecommons\.org/(?:licenses|publicdomain)/[a-z+\-]+/[\d.]+/?',
                              page, re.I))
    if len(licences) != 1:
        return {'dropped': 'unknown licence'}
    licence = next(iter(licences))
    if not LICENCE.fullmatch(licence):
        return {'dropped': 'licence'}
    preview = re.search(fr'https://cdn\.freesound\.org/previews/{int(key) // 1000}/{key}_(\d+)-hq\.mp3\b', page)
    if not preview:
        return {'dropped': 'missing preview'}
    duration = re.search(r'data-duration="(\d+(?:\.\d+)?)"', page)
    if not duration or float(duration[1]) <= 0:
        return {'dropped': 'unavailable duration'}
    if float(duration[1]) > SECONDS and not excerpt:
        return {'dropped': 'long'}
    return dict(licence=licence, preview=preview[0], account=preview[1], sourceSeconds=float(duration[1]))


def verify_preview(key, meta):
    account = meta['account']
    verify(account.isdigit() and LICENCE.fullmatch(meta['licence'])
           and meta['preview'] == f'https://cdn.freesound.org/previews/{int(key) // 1000}/{key}_{account}-hq.mp3',
           'Invalid preview ID, uploader or licence')


def lookup(row, directory, excerpt=False):
    key = row['id']
    path = directory / 'pages' / (key + '.json')
    if path.is_file():
        cached = json.loads(path.read_text())
        if 'dropped' in cached and not (excerpt and cached['dropped'] == 'long'):
            return cached
        if 'dropped' not in cached:
            # Never use an arbitrary cached URL or an ineligible licence.
            verify_preview(key, cached)
            if not excerpt and cached['sourceSeconds'] > SECONDS:
                return {'dropped': 'long'}
            return cached
    with tempfile.TemporaryDirectory(dir=directory) as tmp:
        target = Path(tmp) / 'page.html'
        # Serialize web pages. A second worker can process a licensed CDN
        # preview without a burst of simultaneous page requests.
        with PAGE_LOCK:
            time.sleep(.4)
            status = subprocess.run([
                'curl', '-q', '-sS', '--proto', '=https', '--connect-timeout', '15',
                '--max-time', '35', '--max-filesize', '1700000', '--retry', '2',
                '--user-agent', 'Mozilla/5.0 (DGE research; non-commercial label evaluation)',
                '-w', '%{response_code}', '-o', str(target), row['url'],
            ], capture_output=True, text=True)
        page = target.read_text(errors='replace') if target.exists() else ''
        if status.returncode or (status.stdout == '404' and 'freesound' not in page.lower()):
            raise OSError(f'Unverified page response for {key}. Resume with --download after recovery.')
        if status.stdout in ['404', '410', '301', '302', '308']:
            # An account rename needs another identity check. Exclude redirects.
            result = {'dropped': 'gone or renamed'}
        elif status.stdout != '200':
            raise OSError(f'Freesound HTTP {status.stdout}. Resume with --download after recovery.')
        else:
            # Retain the licence and URL even when the caller needs a short
            # clip. A later excerpt pass can reuse the same verified page.
            result = inspect_page(key, page, excerpt=True)
    write(path, result)
    if not excerpt and result.get('sourceSeconds', 0) > SECONDS:
        return {'dropped': 'long'}
    return result


def collect(row, directory, excerpt=False):
    info = lookup(row, directory, excerpt)
    if 'dropped' in info:
        return info
    try:
        result = collect_one({**row, **info}, directory)
    except subprocess.CalledProcessError:
        return {'dropped': 'undecodable preview'}
    if 'dropped' in result:
        return result
    if result['cropped'] and not excerpt:
        return {'dropped': 'long'}
    if info['sourceSeconds'] > SECONDS:
        if result['seconds'] != SECONDS:
            return {'dropped': 'incomplete'}
        result = {**result, 'cropped': True}
    if abs(result['seconds'] - min(info['sourceSeconds'], SECONDS)) > .12:
        return {'dropped': 'incomplete'}
    return {**row, **info, **result}


def collect_jobs(pool, directory, jobs, excerpt):
    # Bound pending work as well as concurrency. An unavailable source
    # should stop this pass before requesting the remainder of the pool.
    for start in range(0, len(jobs), 2):
        pair = jobs[start:start + 2]
        yield from zip(pair, pool.map(lambda x: collect(x[1], directory, excerpt), pair))


def download(work, groups, initial, base):
    directory = work / 'catalog-extra'
    for folder in ['pages', 'records', 'audio']:
        (directory / folder).mkdir(exist_ok=True)
    seen = prior_pcm(work)
    accepted = {s: [] for s in SPLITS}
    attempted, dropped, accounts = set(), {}, {}
    pending = initial
    total = 0
    with ThreadPoolExecutor(max_workers=2) as pool:
        for excerpt in [False, True]:
            if excerpt:
                # Revisit licensed long recordings only for unsupported tags.
                # Count other references plus all complete clips just accepted.
                groups = {s: [r for r in rows if dropped.get(r['id']) == 'long'] for s, rows in groups.items()}
                base = {s: Counter({t: PER_LABEL - int(base[s][t] == 0)
                                    for r in rows for t in r['labels']}) for s, rows in groups.items()}
                pending = {s: select(groups[s], base[s], accepted=accepted[s]) for s in SPLITS}
                attempted.clear()
            while any(pending.values()):
                # Interleave dev and test while retaining a stable selection order.
                jobs = [(s, pending[s][i]) for i in range(max(map(len, pending.values()))) for s in ['test', 'dev']
                        if i < len(pending[s])]
                for (split, r), meta in collect_jobs(pool, directory, jobs, excerpt):
                    key = r['id']
                    attempted.add(key)
                    dropped.pop(key, None)
                    if 'dropped' in meta:
                        dropped[key] = meta['dropped']
                    elif meta['pcmSha256'] in seen:
                        dropped[key] = 'duplicate'
                    elif accounts.setdefault(meta['account'], split) != split:
                        dropped[key] = 'account in other split'
                    else:
                        total += meta['bytes']
                        verify(total <= BYTE_LIMIT, 'Download budget exceeded')
                        seen.add(meta['pcmSha256'])
                        accepted[split].append(meta)
                    if key in dropped and 'dropped' not in meta:
                        (directory / 'audio' / (key + '.flac')).unlink(missing_ok=True)
                    if len(attempted) % 20 == 0:
                        print(len(attempted), 'screened,', len(dropped), 'omitted,', total, 'bytes', flush=True)
                pending = {s: select(groups[s], base[s], attempted, accepted[s]) for s in SPLITS}
    return accepted, dropped


def save(directory, selected, dropped):
    all_items = [r for rows in selected.values() for r in rows]
    verify(len({r['id'] for r in all_items}) == len(all_items), 'Repeated ID')
    verify(len({r['pcmSha256'] for r in all_items}) == len(all_items), 'Repeated recording')
    for field in ['artist', 'account']:
        verify(not ({r[field] for r in selected['dev']} & {r[field] for r in selected['test']}), 'Overlapping artists')
    tags = sorted({tag for r in all_items for tag in r['labels']})
    stats = {}
    for split, rows in selected.items():
        items = []
        for r in rows:
            verify_preview(r['id'], r)
            verify(r['protected'] and protected(r['username']) and artist(r['username']) == r['artist'],
                   'Non-reserved or changed artist')
            verify(0 < r['seconds'] <= SECONDS and (not r['cropped'] or r['seconds'] == SECONDS), 'Invalid excerpt')
            verify(r['labels'] and sha((directory / 'audio' / (r['id'] + '.flac')).read_bytes()) == r['sha256'],
                   'Missing labels or changed preview')
            items.append(item(r))
        write(directory / (split + '.json'), dict(items=items, tags=tags))
        by_label = {}
        for label in tags:
            sources = [r for r in rows if label in r['labels']]
            if sources:
                evidence = Counter(r['evidence'][label].split(':')[0] for r in sources)
                by_label[label] = dict(positives=len(sources), artists=len({r['artist'] for r in sources}),
                                       cropped=sum(r['cropped'] for r in sources), protected=len(sources),
                                       exactTag=evidence['tag'], evidence=evidence)
        stats[split] = dict(clips=len(items), artists=len({r['artist'] for r in rows}), labels=len(by_label),
                            cropped=sum(r['cropped'] for r in rows), protected=len(rows), byLabel=by_label)
    report = dict(source=SOURCE, metadataSha256=META, selectionSha256=PLAN, exclusionsSha256=EXCLUSIONS,
                  catalogSha256=VOCAB, priorPcmSha256=PRIOR_PCM, transferPcmSha256=TRANSFER_PCM,
                  supportSha256=dict(freesound=COUNTS, references=REFERENCES), resultSha256=digest(selected),
                  labels=len(tags), omitted=Counter(dropped.values()), splits=stats,
                  truth='Creator tags and titles supply weak positives only. Unnamed sounds are unknown.',
                  scope='Known training artist and ID exclusions cannot rule out every private training source.')
    write(directory / 'coverage.json', report)
    write(directory / 'provenance.json', dict(report, dropped=dropped, items=selected))
    (directory / 'README.md').write_text('# Freesound supplementary controls\n\n' + __doc__.split('\n', 1)[1] + '''
The selection uses uploader-separated partitions with a target of twelve
positive examples per label across the reference sets. Missing metadata or
restricted licences reduce the number of usable recordings. Only CC0 or CC
BY 3.0/4.0 previews are included. See provenance.json for creator credits,
page, licence and preview URLs, source durations, checksums and tag evidence.
The private FLAC files are 44,100 Hz mono PCM 16-bit. Only coverage.json is
an aggregate suitable for publication.
''')
    print('Final selection', digest(selected), len(tags), 'labels,', len(all_items), 'clips', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--download', action='store_true')
    args = parser.parse_args()
    groups, initial, base = plan(args.work)
    if args.download:
        save(args.work / 'catalog-extra', *download(args.work, groups, initial, base))
