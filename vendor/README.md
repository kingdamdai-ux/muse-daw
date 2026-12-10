# Media encoders

These are unmodified npm distributions. They are loaded as replaceable, local
scripts when the corresponding export format is first used.

- `lamejs.iife.js` is [@breezystack/lamejs 1.2.7](https://www.npmjs.com/package/@breezystack/lamejs/v/1.2.7),
  a JavaScript port of the [LAME MP3 encoder](https://lame.sourceforge.io/).
  [Corresponding source](https://github.com/shijinyu/lamejs/tree/1fb0ef5fa177413107e2e107d054a9b994e3f79c).
  See [upstream notice](lamejs-NOTICE.txt), [LGPL 3.0](LGPL-3.0.txt) and [GPL 3.0](GPL-3.0.txt).
- `libflac.js` is [libflacjs 5.6.0](https://www.npmjs.com/package/libflacjs/v/5.6.0),
  the self-contained JavaScript build of the FLAC encoder. See [license](libflac-LICENSE.txt).
- `mediabunny.min.js` is the unmodified browser bundle `dist/bundles/mediabunny.min.cjs`
  from [Mediabunny 1.66.6](https://www.npmjs.com/package/mediabunny/v/1.66.6),
  used to encode and mux waveform videos with WebCodecs.
  See [corresponding source](https://github.com/Vanilagy/mediabunny/tree/99644396deeba1d32912aa901cd94cc458e07bc0)
  and [MPL 2.0](mediabunny-LICENSE.txt).
