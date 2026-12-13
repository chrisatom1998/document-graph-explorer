"""Create matched, procedural probes for the upload catalog.

Run with OPENBLAS_NUM_THREADS=1 python scripts/upload-tags/catalog_synthetic.py WORK
after generating WORK/catalog.json. Rendering uses NumPy, SciPy and SoundFile.

Each of ten independently seeded sessions makes the same set of designs. Keep a
session together. Some designs share the exact same dry phrase, noise or drum
hits. Different sessions still share the synthesis code. These are construction
checks, not independent evidence that a listener will use the intended words.
This distinction matters most for subjective character descriptions. Neither
this script nor its annotations use any detector scores or recorded samples.

Positive references describe the intended patch, articulation or operation.
Negatives are explicit contrasts. All other recording/label pairs stay unknown.
"""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np

RATE = 44100
SEED = 'catalog-synthetic-v1'
SPLITS = {'dev': range(0, 5), 'test': range(5, 10)}

# Use stored catalog names. "plucked", "falling" and "reverberant" are
# displayed as "one shot", "downlifter" and "wet", respectively.
# Each row names a design, its positive references and its negative controls.
RECIPES = (
    ('pluck', 'synth pluck,synth hit,plucked,dry', 'sustained,atmospheric pad,swelling'),
    ('pad', 'atmospheric pad,synth chord,airy,swelling', 'synth pluck,synth hit,staccato,synth lead,percussion'),
    ('lead', 'synth lead,gliding', 'synth arpeggio,synth chord,sound effect'),
    ('vowel', 'vocal-like synth,nasal', 'voice,synth chord'),
    ('arp', 'synth arpeggio,rhythmic,staccato', 'synth chord,gliding,sustained'),
    ('supersaw', 'supersaw,bright,synth chord', 'chiptune synth,sub bass,dark'),
    ('acid', 'acid synth,gliding,filtered', 'synth chord,sub bass'),
    ('brass', 'brass synth,staccato', 'string synth,atmospheric pad'),
    ('strings', 'string synth,sustained,synth chord', 'brass synth,plucked'),
    ('chip', 'chiptune synth,synth arpeggio,rhythmic',
     'supersaw,fm synth,chorused,acid synth,drum loop,synth bass,vocal-like synth'),
    ('fm', 'fm synth,metallic,glassy,synth hit', 'chiptune synth,woody'),
    ('sub', 'synth bass,sub bass,dark,smooth,sustained',
     'reese bass,wobble bass,bass growl,foghorn bass,808 bass,bright,gritty,pulsing,falling,rhythmic'),
    ('reese', 'synth bass,reese bass', 'sub bass,808 bass'),
    ('wobble', 'synth bass,wobble bass,filtered,wobbling,rhythmic', 'sub bass'),
    ('growl', 'synth bass,bass growl,distorted', 'sub bass,smooth'),
    ('boom', 'synth bass,808 bass,falling', 'reese bass,wobble bass'),
    ('foghorn', 'synth bass,foghorn bass', 'sub bass'),
    ('rise', 'sound effect,riser,swelling', 'falling,drums'),
    ('fall', 'sound effect,falling', 'riser,swelling'),
    ('impact', 'sound effect,impact,percussive,reverberant', 'riser,dry'),
    ('whoosh', 'sound effect,whoosh,filter sweep,filtered', 'laser,synthesizer'),
    ('crash', 'crash cymbal,cymbal,metallic,percussive', 'reverse cymbal,reverse effect,swelling,hollow,warm'),
    ('reverse', 'reverse cymbal,reverse effect,sound effect,swelling', 'laser,sub drop,impact'),
    ('drop', 'sound effect,sub drop,falling', 'riser,reverse cymbal'),
    ('laser', 'sound effect,laser,falling', 'whoosh,riser'),
    ('stop', 'sound effect,record stop,falling', 'riser'),
    ('glitch', 'sound effect,glitch effect', 'record stop'),
    ('beat', 'drum loop,drums,kick,snare,hi-hat,rhythmic', 'snare roll,drum fill,sound effect,syncopated'),
    ('roll', 'snare roll,drum fill,rolling,drums,snare,rhythmic',
     'kick,hi-hat,clave,cymbal,crash cymbal,shaker,top loop'),
    ('top', 'top loop,hi-hat,shaker,rhythmic', 'kick,snare,rolling'),
    ('clave', 'clave,woody,hollow,percussive,percussion,dry', 'metallic,glassy,swelling'),
    ('clean', 'synth chord,staccato,dry',
     'reverberant,bitcrushed,filtered,filter sweep,chorused,flanged,record stop,glitch effect,chops,distorted'),
    ('flange', 'flanged', 'bitcrushed'),
    ('chorus', 'chorused', 'flanged'),
    ('crush', 'bitcrushed,gritty', 'smooth'),
    ('sweep', 'filtered,filter sweep', 'bitcrushed'),
    ('wet', 'reverberant', 'dry'),
    ('chops', 'chops,rhythmic,syncopated', 'vocal chops,voice'),
    ('pulse', 'pulsing,rhythmic,warm', 'wobbling,filtered,airy,nasal,percussive'),
)
TONAL = {row[0] for row in RECIPES[:17]} | {'clean', 'pulse'}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def reference(design, yes, no):
    positive = yes.split(',') + (['synthesizer'] if design in TONAL else [])
    negative = no.split(',')
    if len(positive) + len(negative) != len(set(positive + negative)):
        raise ValueError('Ambiguous label for ' + design)
    return {'cat:' + label: int(label in positive) for label in positive + negative}


def key(session, design):
    return digest(f'{SEED}/{session}/{design}'.encode())


def axis(seconds):
    return np.arange(round(seconds * RATE)) / RATE


def wave(t, frequency, shape='sine', phase=0.):
    """Oscillator in cycles, with a polynomial step correction at hard edges."""
    dt = np.broadcast_to(np.asarray(frequency) / RATE, t.shape)
    cycles = np.cumsum(dt) + phase
    if shape == 'sine':
        return np.sin(2 * np.pi * cycles)

    def edge(u):
        # Two nonzero samples straddling each discontinuity.
        return np.maximum((u - 1) / dt + 1, 0)**2 - np.maximum(1 - u / dt, 0)**2

    u = cycles % 1
    if shape == 'saw':
        return 2 * u - 1 - edge(u)
    # Fraction of each cycle with positive amplitude.
    return np.where(u < shape, 2*(1-shape), -2*shape) + edge(u) - edge((u - shape) % 1)


def contour(t, attack=.01, release=.05):
    return np.minimum(1, t / attack) * np.minimum(1, (t[-1] - t) / release)


def band(x, cutoff, kind='lowpass'):
    from scipy.signal import butter, sosfilt
    return sosfilt(butter(3, cutoff, btype=kind, fs=RATE, output='sos'), x)


def sweep(x, cutoff, resonance=1.5, bandpass=False):
    """Overlap-add with an independently moving narrow resonant peak."""
    n = 1024
    blocks = np.lib.stride_tricks.sliding_window_view(np.pad(x, n), n)[::n//2]
    window = np.sin(np.pi * (np.arange(n) + .5) / n)
    spectrum = np.fft.rfft(blocks * window)
    centers = np.pad(cutoff, n, mode='edge')[n//2::n//2][:len(blocks)]
    u = np.fft.rfftfreq(n, 1 / RATE)[None, :] / centers[:, None]
    gain = resonance * np.exp(-12 * (u - 1)**2)
    if not bandpass:
        gain += 1 / (1 + u**6)
    frames = np.fft.irfft(gain * spectrum) * window
    y = np.zeros(len(x) + 2*n)
    for j, frame in enumerate(frames):
        offset = j * (n//2)
        y[offset:offset+n] += frame
    return y[n:-n]


def space(x, rng):
    """Decaying diffuse, damped room tail with a short pre-delay."""
    from scipy.signal import fftconvolve
    t = axis(1.65)
    ir = band(rng.normal(size=len(t)), 5700) * np.exp(-4.1*t)
    ir[t < .02] = 0
    return .64*x + .8*fftconvolve(x, ir / np.linalg.norm(ir))[:len(x)]


def detune(t, root, cents, rng, vibrato=False):
    y = np.zeros_like(t)
    for c in cents:
        note = root * 2**(c/1200)
        if vibrato:
            note *= 1 + .005*np.sin(2*np.pi*rng.uniform(4, 6)*t + rng.uniform(0, 6))
        y += wave(t, note, 'saw', phase=rng.random())
    return y / np.sqrt(len(cents))


def render(session):
    """One set of related probes. Never split these across dev and test."""
    rng = np.random.default_rng(int(key(session, 'rng')[:16], 16))
    f = 440 * 2**((rng.integers(58, 68)-69)/12)
    bass = rng.uniform(39, 56)
    step = rng.uniform(.30, .39)
    t = axis(8*step)
    u = t / (8*step)
    triad = [f, f * 2**(rng.choice([3, 4])/12), f * 2**(7/12)]
    noise = rng.normal(size=len(t))
    z = np.zeros_like(t)
    out = {}

    def play(target, offset, sample):
        start = round(offset * RATE)
        size = min(len(sample), len(target)-start)
        target[start:start+size] += sample[:size]

    # Pluck with partial-dependent damping. The attack loses high harmonics
    # much faster than the fundamental.
    a = axis(2.5*step)
    out['pluck'] = contour(a, .001) * sum(
        wave(a, f*h) * np.exp(-(7 + h*2)*a) / np.sqrt(h) for h in range(1, 18))
    bed = sum(detune(t, note/2, [-7, 0, 7], rng) for note in triad)
    air = band(noise, 5200, 'highpass')
    out['pad'] = space((band(bed, 1600) + .18*air) * contour(t, 1.55, .36), rng)
    out['supersaw'] = contour(t) * sum(detune(t, note, [-29, -16, -8, 0, 7, 17, 28], rng) for note in triad)
    strings = sum(detune(t, note, [-11, -3, 5, 12], rng, True) for note in triad)
    out['strings'] = contour(t, .24, .24) * band(strings, 4100)
    # Formants of a gliding synthetic vowel. Only the resonances move.
    openness = .5 - .5*np.cos(4*np.pi*u)
    buzz = wave(t, f/2, 'saw')
    out['vowel'] = contour(t) * sum(sweep(buzz, center, 1., True) * gain for center, gain in
                                    [(450+330*openness, 1), (1950-720*openness, 2.5), (2400+80*openness, 1.6)])
    arp, chip, brass = z.copy(), z.copy(), z.copy()
    for i in range(8):
        a = axis(step*.61)
        note = [*triad, 2*f][i % 4]
        play(arp, i*step, wave(a, note, 'saw') * contour(a, .002) * np.exp(-8*a))
        play(chip, i*step, wave(a, note*2, .25) * contour(a, .002, .007))
        if i in (0, 2, 5, 6):
            stab = detune(a, note*(1-.04*np.exp(-90*a)), [-4, 4], rng)
            play(brass, i*step, contour(a, .033) * sweep(stab, 500 + 3600*contour(a, .05, .15), .5))
    out.update(arp=arp, chip=chip, brass=brass)
    melody = np.interp(t/step, [0, .86, 1, 2.8, 3, 3.9, 4, 5.8, 6, 8], [0, 0, 7, 7, 3, 3, 12, 12, 10, 10])
    out['lead'] = contour(t) * band(wave(t, f * 2**(melody/12), .45), 3100)
    accent = np.exp(-7*(t/step % 1))
    acid = np.tanh(1.7*wave(t, f/2 * 2**(melody/12), 'saw'))
    out['acid'] = np.tanh(1.4*sweep(acid, 380+3000*accent, 6)) * (.45 + accent)
    a = axis(5*step)
    mod = 5*np.exp(-2.8*a)*wave(a, f*rng.uniform(2.62, 3.64))
    out['fm'] = np.sin(2*np.pi*f*2*a + mod) * np.exp(-2.6*a)

    # Bass patches share a root, with independent pitch, filter and amplitude envelopes.
    sub = wave(t, bass)
    out['sub'] = sub * contour(t, .04, .12)
    out['reese'] = band(detune(t, bass, [-53, 0, 49], rng), 2100) + .4*sub
    lfo = .5 - .5*np.cos(2*np.pi*t/step)
    out['wobble'] = sweep(wave(t, bass, 'saw'), 120+2300*lfo**2, 2.6)
    grit = np.tanh(5*wave(t, bass, 'saw') + 1.8*wave(t, bass*1.98))
    out['growl'] = np.tanh(3*(.25*grit + sweep(grit, 330+970*openness, 4, True)))
    out['boom'] = np.tanh(1.35*wave(t, bass*(1.35-.56*u + 2.8*np.exp(-55*t)))) * np.exp(-1.2*t)
    fog = detune(t, bass*1.48, [-27, -6, 16, 30], rng)
    out['foghorn'] = np.tanh(sweep(fog, 300+600*contour(t, .25, 1.4), 2.2)) * contour(t, .16, .5)

    # Use the identical samples in both directions for these two forward /
    # reverse comparisons. Only onset and pitch direction differ.
    rise = (.1+u**2) * (wave(t, f/2*2**(3*u), 'saw') + .24*noise)
    out['rise'], out['fall'] = rise, rise[::-1]
    crack = band(noise, 6500) * np.exp(-24*t)
    hit = wave(t, bass*(1+6*np.exp(-20*t))) * np.exp(-4*t)
    out['impact'] = space(hit + 1.4*crack + .12*noise*np.exp(-3*t), rng)
    out['whoosh'] = sweep(noise, 170*2**(4.5*u), 2., True) * np.exp(-17*(u-.5)**2)
    metal = sum(wave(t, f*r, .5) for r in (2.1, 2.95, 3.61, 4.23, 5.61, 6.11))
    crash = band(air + .20*metal, 2700, 'highpass') * np.exp(-2.7*t)
    out['crash'], out['reverse'] = crash, crash[::-1]
    out['drop'] = wave(t, bass*3.8*2**(-2.8*u)) * (1-.75*u)
    a = axis(1.6*step)
    out['laser'] = wave(a, f*(.55+18*np.exp(-13*a))) * np.exp(-7*a)

    # A small electronic kit used in three arrangements of the same length.
    beat, roll, top = z.copy(), z.copy(), z.copy()
    kick = np.tanh(1.6*wave(t, bass*(1.28+3*np.exp(-38*t)))) * np.exp(-11*t)
    snare = (.62*wave(t, f*.71)*np.exp(-18*t) + band(noise, 1050, 'highpass')*np.exp(-21*t))
    hat = crash * np.exp(-38*t)
    shaker = air * (1 - np.exp(-125*t)) * np.exp(-26*t)
    for i in range(8):
        play(beat, step*i, kick if i % 2 == 0 else .53*snare)
        for j in (0, 1):
            play(beat, step*(i+.5*j), (.18-.05*j)*hat)
            play(top, step*(i+.5*j), (.34+.08*j)*hat)
            play(top, step*(i+.5*j+.26), rng.uniform(.17, .32)*shaker)
        for j in range(4):
            play(roll, step*(i+j/4), snare * (.08+i/8) * rng.uniform(.68, 1.))
    out.update(beat=beat, roll=roll, top=top)
    a = axis(.65)
    out['clave'] = sum(wave(a, f*ratio) * np.exp(-decay*a) for ratio, decay in
                       [(4.4, 40), (6.0, 55), (10.7, 98)]) + .5*noise[:len(a)]*np.exp(-550*a)

    # Multiple effects on exactly the same dry chord figure. Its last rest
    # lets the reverberator ring out, and gives a strong negative for dry.
    clean = z.copy()
    for i in (0, 1, 2.5, 3.5):
        a = axis(step*.82)
        notes = sum(wave(a, note*(1 if i < 2 else .75), 'saw') for note in triad)
        play(clean, i*step, notes * contour(a, .005) * np.exp(-2*a))
    clean = band(clean, 6000)
    out['clean'] = clean
    delayed = lambda seconds: np.interp(t-seconds, t, clean, left=0)
    delay = .0023 + .0022*np.sin(2*np.pi*1.75*t)
    out['flange'] = clean + .96*delayed(delay)
    out['chorus'] = clean + sum(.47*delayed(.021 + .005*np.sin(2*np.pi*rate*t + j))
                                for j, rate in enumerate([.4, .73, 1.07]))
    hold = int(rng.integers(6, 12))
    out['crush'] = np.repeat(np.rint(clean[::hold]*3)/3, hold)[:len(t)]
    out['sweep'] = sweep(clean, 180*2**(5.6*openness), 3.)
    out['wet'] = space(clean, rng)
    # Linear tape-speed brake starting a tenth of the way into the clip.
    position = u - np.maximum(0, u-.1)**2 / (2*.9)
    out['stop'] = np.interp(position*8*step, t, clean) * (1-u**4)
    glitch, chops = z.copy(), z.copy()
    for _ in range(57):
        sample = axis(rng.uniform(.004, .045))
        start = rng.integers(0, len(clean)//2)
        play(glitch, rng.uniform(.01, t[-1]), clean[start:start+len(sample)])
    for i in range(2):
        for offset, src in zip([0, .75, 1.5, 2.75, 3.5], [3.55, 1.15, 0, 2.65, .2]):
            a = axis(.40*step)
            start = round(src*step*RATE)
            sample = clean[start:start+len(a)] * contour(a, .002, .008)
            play(chops, (4*i+offset)*step, sample * (.4 if offset == 0 else 1))
    out.update(glitch=glitch, chops=chops)
    out['pulse'] = (wave(t, f/2) + .28*wave(t, f) + .10*wave(t, 1.5*f)) * (.08+.92*lfo)
    return out


def quantize(signal):
    if signal.ndim != 1 or not .4*RATE <= len(signal) <= 4*RATE or not np.isfinite(signal).all():
        raise ValueError('Invalid signal')
    y = signal - np.mean(signal)
    edge = np.linspace(0, 1, round(.0015*RATE))
    y[:len(edge)] *= edge
    y[-len(edge):] *= edge[::-1]
    peak = np.max(np.abs(y))
    if peak < 1e-5:
        raise ValueError('Silent probe')
    return np.rint(y * (.9*32767/peak)).astype('<i2')


def write_json(path, data):
    path.write_text(json.dumps(data, indent=2, sort_keys=True) + '\n')


def prepare(work):
    import scipy
    import soundfile as sf

    references = {d: reference(d, yes, no) for d, yes, no in RECIPES}
    tags = sorted({k.removeprefix('cat:') for row in references.values() for k in row})
    catalog = json.loads((work/'catalog.json').read_text())['labels']
    unsupported = set(tags) - {r['label'] for r in catalog}
    if unsupported:
        raise ValueError('Unknown catalog labels: ' + str(unsupported))

    root = work/'catalog-synthetic'
    audio = root/'audio'
    audio.mkdir(parents=True, exist_ok=True)
    seen = set()
    designs = {}
    for name, sessions in SPLITS.items():
        items = []
        for session in sessions:
            probes = render(session)
            if set(probes) != set(references):
                raise ValueError('Render and annotations do not match')
            for design, signal in probes.items():
                pcm = quantize(signal)
                stem = key(session, design)[:24]
                path = audio/(stem + '.flac')
                sf.write(path, pcm, RATE, subtype='PCM_16')
                decoded, rate = sf.read(path, dtype='int16')
                if rate != RATE or not np.array_equal(decoded, pcm):
                    raise ValueError('FLAC did not preserve PCM')
                fingerprint = digest(pcm.tobytes())
                uid = 'render:' + stem
                if fingerprint in seen or uid in designs:
                    raise ValueError('Repeated audio or ID')
                seen.add(fingerprint)
                designs[uid] = design
                items.append(dict(id=uid, artist=f'render-family-{session:02d}', labels=references[design],
                                  seconds=len(pcm)/RATE, sha256=digest(path.read_bytes()), pcmSha256=fingerprint))
        items.sort(key=lambda item: item['id'])
        write_json(root/(name + '.json'), dict(items=items, tags=tags))
        print(name, len(items), 'probes in', len(sessions), 'groups')
    write_json(root/'provenance.json', dict(seed=SEED, designs=designs, rate=RATE,
                                           generator=digest(Path(__file__).read_bytes()), numpy=np.__version__,
                                           scipy=scipy.__version__, soundfile=sf.__version__,
                                           libsndfile=sf.__libsndfile_version__))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    prepare(parser.parse_args().work)
