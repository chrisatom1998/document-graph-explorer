import {it,expect,vi} from 'vitest';
import {DecodedMusicCache,musicDecoderFromSnapshot} from './musicDecodedCache';
const snapshot=(seconds=10)=>({
  durationSeconds:seconds,
  rates:new Map((seconds<=10?[16000,32000,44100,48000]:[16000,44100,48000]).map(rate=>[rate, new Float32Array(rate*seconds).fill(.5)])),
});
it('reuses exact native PCM with owned output buffers and bounds retained snapshots',async()=>{
  const cache = new DecodedMusicCache();
  for (const key of ['a', 'b', 'c', 'd', 'e']) cache.remember(key, snapshot());
  expect(cache.take('a')).toBeUndefined();
  const b = cache.take('b')!;
  expect(cache.take('b')).toBeUndefined();
  const open = vi.fn();
  const d = musicDecoderFromSnapshot(b, open);
  for (const rate of [16000, 32000, 44100, 48000]) {
    const output = await d.read(1, 2, rate);
    expect(output.length).toBe(rate * 2);
    expect(output[0]).toBe(.5);
    structuredClone(output, { transfer: [output.buffer] });
    expect(b.rates.get(rate)![rate]).toBe(.5);
  }
  expect(open).not.toHaveBeenCalled();
  d.close();
  await expect(d.read(0,1,16000)).rejects.toThrow('closed');
});
it('accounts for removal and replacement and caps the number of tiny clips', () => {
  const cache = new DecodedMusicCache();
  for (let n=0; n<5; n++) cache.remember('same', snapshot(30));
  cache.remember('other', snapshot(30));
  expect(cache.take('same')).toBeDefined();
  cache.forget('other');
  for (let n=0; n<33; n++) cache.remember(String(n), snapshot(.1));
  expect(cache.take('0')).toBeUndefined();
  expect(cache.take('1')).toBeDefined();
});
it('keeps unknown rates on the real decoder and closes it once after cancellation',async()=>{
 const fallback={durationSeconds:11,read:vi.fn(async()=>new Float32Array(320000)),close:vi.fn()},open=vi.fn(async()=>fallback),control=new AbortController();const d=musicDecoderFromSnapshot(snapshot(11),open,control.signal);await d.read(0,10,32000);await d.read(0,10,32000);expect(open).toHaveBeenCalledTimes(1);expect(fallback.read).toHaveBeenCalledTimes(2);control.abort();d.close();await Promise.resolve();expect(fallback.close).toHaveBeenCalledTimes(1);await expect(d.read(0,10,16000)).rejects.toThrow();
});
it('rejects unbounded, long, incomplete or wrong-rate snapshots',()=>{
 const c=new DecodedMusicCache();for(const s of [{...snapshot(),durationSeconds:31},{durationSeconds:10,rates:new Map([[16000,new Float32Array(1)]])},{...snapshot(),rates:new Map([[1,new Float32Array(1)],[2,new Float32Array(1)],[3,new Float32Array(1)]])}]){c.remember('a',s);expect(c.take('a')).toBeUndefined();}
});
