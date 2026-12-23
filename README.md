# 🥁 Desk Drummer

**Tap your mug, your notebook and your laptop. Each one plays a different drum.**

Desk Drummer listens through your microphone, learns what each object on your desk sounds like from five taps, and from then on every tap plays its own drum: kick, snare or hi-hat. Loop what you play, switch kits, and download the beat as a WAV or MIDI file. It all runs in your browser. No account, no API keys, no server, and your mic audio never leaves the page.

**Try it:** https://abhinavt27.github.io/desk-drummer/

## Test it in a minute

1. Open the link on your laptop. Press **Try the sample** to hear it straight away (no mic needed).
2. Press **Use my mic** and allow the microphone.
3. Tap your mug, then a notebook, then the laptop, 5 times each. The dots fill in as it learns.
4. Tap a beat. Each object should play its own drum, and the bar under each pad shows how sure it was.
5. Press **Record**, play along with the click for 4 bars, and press **⬇ WAV** or **⬇ MIDI**.
6. Open the same link on your phone to check it works there too.

Headphones help (see "Good to know" below).

## What you get

- **Teach mode.** Five taps per object. It measures a sound fingerprint for each tap (the shape of its spectrum in the first 20 ms, how it rings, how bright and how noisy it is) and tells you whether it can tell your objects apart.
- **Live drums.** Each new tap is matched to the nearest fingerprints (a k-nearest-neighbour classifier, all in the page) and plays the drum you picked for that object. Tap harder and it plays louder. Sounds that match nothing are ignored.
- **Looper.** 4 bars of 4/4 with a count-in. Your taps snap to the nearest 16th note, so a messy rhythm comes back on the beat. Stack up to 4 layers, mute or delete any of them.
- **Three kits.** 808, Lo-fi and Orchestral (timpani, concert snare, triangle). Switch any time, even while the loop plays.
- **Export.** A WAV of the loop (it loops seamlessly), a General MIDI drum file for any music app, and a share link that carries the whole beat inside the URL.
- **Latency meter.** Shows how long a tap takes to become a drum, split into listening, page and speaker time.
- **Sample mode.** A tap clip ships in `samples/`, so the page works without a mic, and the tests run on it.

## Good to know (the honest bits)

- **Latency is real.** It waits about 20 ms to hear enough of each tap to tell your objects apart, then the browser and speakers add their own delay. The meter shows what the browser can measure; the mic adds a little more that browsers don't report. Bluetooth headphones add a lot more than wired ones.
- **Speakers can hear the drums.** Without headphones, it ignores taps for a moment after each drum (and around each looped hit) so the speakers don't set it off. That can swallow a tap that lands right on top of a drum. Tick "I'm wearing headphones" to turn that off.
- **The shipped sample clip is synthetic.** It was made with sound synthesis (`tools/make-sample-clip.mjs`), not recorded at a real desk, because the build machine has no microphone. Real desks are messier: two objects that sound alike will get mixed up, and the teach check will tell you when that happens. To replace it, teach the app with your mic, press **Save my taps as the sample**, and put the two downloaded files in `samples/`. The tests pick them up automatically.
- **One tap at a time.** A single mic can't separate two objects hit at the same instant; it hears one tap.
- **Drums are synthesised in plain JavaScript** (no Tone.js and no sample files), so the page has no outside dependencies and the WAV you download is exactly what you heard.

## Run it locally

Browsers only allow the microphone and audio worklets on `https://` pages or `localhost`, so open it through a server rather than double-clicking the file:

```bash
npm run serve        # then open http://localhost:5173
```

Any static server works (`python3 -m http.server` too).

## Tests

```bash
npm test             # 43 tests, no install needed (Node 20+)
```

They cover the FFT and fingerprints, the tap detector (timing, noise, refractory time, the speaker guard), the classifier, tempo snap, the MIDI and WAV writers, the share-link format, and every kit. The sample-clip tests run the real pipeline on every labelled clip in `samples/`: every tap must be found within 5 ms with no extras, and the groove must be classified at least 95% right, also 14 dB quieter, and at least 90% with extra background noise.

There is also a page smoke test that loads the app in a fake browser (jsdom with a stand-in for Web Audio, so no real sound) and clicks through sample mode, teaching, recording, export and the share link:

```bash
npm install && npm run test:page
```

## How it works

```
mic ─▶ AudioWorklet (audio thread)                     page (main thread)
       • 60 Hz high-pass                               • fingerprint: 20 log-mel bands of the
       • fast vs slow envelope: a tap is a sudden        first 1024 samples, 8 bands of how it
         jump above the recent level and the noise       rings, brightness, roll-off, noisiness,
         floor (70 ms refractory)                        zero crossings, decay
       • grabs 1024 samples (64 before the tap) ─────▶ • k-NN against your 15 teach taps
                                                       • plays the drum, records into the loop
```

## What's inside

```
index.html, style.css
src/
  app.js               page wiring: audio graph, teach mode, looper, export
  detector-worklet.js  tap detector on the audio thread
  onset.js             streaming tap detector (also used by the tests)
  dsp.js               FFT, mel bands, fingerprint features
  classifier.js        k-nearest-neighbour classifier with an "unknown" cut-off
  train.js             teach a classifier from a labelled clip
  synth.js             the three drum kits, rendered from scratch
  pattern.js           the 4-bar, 64-step loop and tempo snap
  midi.js, wav.js      file export
  share.js             beat <-> URL
samples/               desk-taps.wav + desk-taps.json (synthetic, see above)
tools/make-sample-clip.mjs
tests/                 node --test suites, plus tests/page smoke tests
```

## License

MIT. See [LICENSE](LICENSE).
