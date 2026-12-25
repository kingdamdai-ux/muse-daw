# AGENTS.md — Guidelines for Coding Agents (Codex / Antigravity / Claude)

Read this file first before modifying `muse-daw`. Detailed specs live in:
- `docs/architecture.md` — 4-layer architecture & Route A → Route B roadmap
- `docs/project-ir-v2.schema.json` — `MuseProject IR v2` (`960 PPQN`) JSON Schema
- `docs/mcp-protocol.md` — `muse-daw-mcp` tool set & objective audio analysis spec
- `docs/codex/milestone-2-issues.md` — Sequenced Milestone 2 implementation tasks (`M2-1` .. `M2-5`)
- `docs/codex/milestone-5a-issues.md` — Route A completion tasks (`M5A-1` .. `M5A-5`: sustained/live SFZ & FM, CC0 melodic SFZ packs, browser IR v2 & 128-bar UI, live DSP UI, and SSE `browser_preview_sync`)
- `docs/codex/milestone-5e-surge.md` — Windows x64 CLAP host & Surge XT 1.3.4 verification (`M5E-1` .. `M5E-5`)
- `docs/codex/milestone-6-hybrid.md` — Route A × Route B Hybrid Engine tasks (`M6-1` .. `M6-5`: CLAP v4 arbitrary BPM/128-bar/CC/PitchBend, 16 Surge XT presets + Route A fallbacks, `MUSE_AUDIO_BACKEND=hybrid` stem-into-WebAudio DSP fusion, live stem preview sync, and full-band showcase)
- `docs/codex/milestone-7-commercial.md` — Commercial-grade sound design, stem caching, subgroup bus glue & 32-bar production tasks (`M7-1` .. `M7-5`: CLAP v5 Macro params/multi-CLAP/32-track, content-addressed dry-stem cache, group bus M4 DSP, 10-piece GM SFZ drum kit + tight studio IR, LRA & section telemetry + "Glass Skyline" showcase)
- `docs/codex/milestone-8-studio.md` — Studio acceleration, open CLAP onboarding & macro visibility, 6 core live SFZ instruments, timeline audio clips & master EQ tasks (`M8-1` .. `M8-5`: Web Audio decode/convolver/export acceleration, `--inspect-plugin` + `clap:register` + macro labels + `detuneCents`, CC0 acoustic guitar & brass SFZ, `audio_clip_write` zero-Base64 timeline audio, Master 8-band EQ + bar/beat findings + "Velvet Meridian" showcase)
- `docs/codex/milestone-9-pro.md` — Pro M/S mixing, CLAP PDC & Audio FX, reference comparison, drum kit piece mix & live sync UX tasks (`M9-1` .. `M9-5`: dev-server sync latch & title restore + bus/master automation, M/S 8-band EQ + VCA `mixPct` + Multiband schema + TPDF dither, CLAP PDC + `Surge XT Effects.clap` Audio FX, `audio_compare_reference` + drum kit piece mix, browser UI integration + "Chrono Horizon" showcase)
- `docs/codex/milestone-10-mastering.md` — Full-chain tempo-synced CLAP FX v7, expressive timeline audio, audio-driven low-band sidechain, bus M/S EQ & ping-pong delay, AI auto-mastering & bus stems tasks (`M10-1` .. `M10-5`: CLAP v7 FX transport/automation & Group/Master `clap-fx`, audio clip `reverse`/`pitchCents`/`pan`, 2-input AudioWorklet low-band sidechain, Group/Aux M/S EQ + Ping-Pong delay + deterministic `note.probability`, `audio_auto_master` + `stemMode: "buses"` + "Solaris Eclipse" showcase)
- `docs/codex/milestone-11-warp-automix.md` — Pro signal routing completion, stereo-linked WSOLA audio warp & loop, SMF 960 PPQN MIDI import & clip transform, CLAP v8 2-input sidechain FX & multi-zone user sampler, and AI auto-mixing tasks (`M11-1` .. `M11-5`: `sends.preFader` + `master.inserts` Web DSP + `includeReturns` Aux stems, `warp`/`stretchRatio`/`sourceBpm`/`loop`, `midi_import` + `clip_transform`, CLAP v8 `sidechainSourceId` + `sampler_configure` `user-sampler`, `audio_auto_mix` + "Aetherial Pulse" showcase)
- `docs/codex/milestone-12-harmony-resampling.md` — Expressive Route A CC64 pedal & articulations & sampler choke/round-robin, pure-core music theory & generative 960 PPQN composition, EQ/Web-FX automation & stereo chorus/saturator & shared Aux CLAP FX, portable `.musepack.zip` bundles & track resampling tasks (`M12-1` .. `M12-5`: `CC64` + `articulation` + `user-sampler` `group`/`offBy`/`seqLength`, `src/core/harmony.js` + `clip_generate` + `harmony_analyze`, `stereo-chorus` + `saturator` + `eq:*`/`fx:*` automation + Aux `clap-fx`, `.assets/` + `.musepack.zip` + `track_bounce`, browser `.musepack.zip` & "Luminous Cathedral" showcase)
- `docs/codex/milestone-13-slicing-clap-v9.md` — Zero-crossing transient/grid audio slicing, atomic arrangement editing & groove templates & melody/countermelody generation, CLAP Host v9 polyphonic note expressions & arbitrary named synth parameters, 2-band stereo imager & bus limiter & bar/phase diagnostics tasks (`M13-1` .. `M13-5`: `audio_slice` + `samplerZone.endSec`, `arrangement_edit` + `groove` + `melody`/`countermelody`, CLAP v9 `pan`/`glideCents`/`brightness`/`pressure` + `"synth:*"`, `stereo-imager` + `bus-limiter` + `includeBarMetrics` + `phase-cancellation` + `autoMonoBass`, browser live DSP & 40-bar multi-meter "Celestial Clockwork" showcase)
- `docs/codex/milestone-14-sidechain-pitch-comping.md` — External-keyed Web sidechain DSP & spectral unmasking, YIN monophonic audio-to-MIDI & custom groove extraction, CLAP v9 synth parameter discovery & stereo tape/ping-pong delay & full custom Aux DSP chains, equal-power audio fades & multi-take comping, and bidirectional browser `.musepack.zip` round-trip tasks (`M14-1` .. `M14-5`: `dynamic-eq`/`vca-compressor` `sidechainSourceId` + external-keyed `auto-unmask`, `audio_to_midi` + `grooveSpec.template="custom"`, `catalog_search_sounds` `paramQuery` + `stereo-delay` + Aux DSP chains, `clip.fadeShape` + `track_comp`, browser `writeMusepack` & 44-bar multi-meter "Aurora Continuum" showcase)
- `docs/codex/milestone-15-harmony-tuning-console.md` — Polyphonic chroma harmony inference & functional progression planner & drum audio-to-MIDI, scale/modulation-locked PSOLA timeline audio pitch correction, external-keyed gate/expander & split-band de-esser & 3-band Linkwitz-Riley multiband auto-mastering, hierarchical console bus DAG & tempo-synced LFO/curve automation generator, and 48-bar multi-meter "Prismatic Odyssey" tasks (`M15-1` .. `M15-5`: `harmony_plan` + `audio_to_midi` `mode="drums"`, `clip.pitchCorrection` + `audio_pitch_correct`, `gate-expander` + `de-esser` + `autoDeEss` + `glueMultiband`, `buses[].outputBusId` + `buses[].sends` + `automation_write` `generator`, browser live DSP & "Prismatic Odyssey" showcase)
- `docs/codex/milestone-16-tempo-stems-motif-multiband.md` — Multi-band audio tempo/beat/downbeat & meter detection, phase-coherent COLA STFT 2/3/4-stem separation, diatonic motif transformation & orchestral voicings, external-keyed 3-band multiband compressor & stereo phaser & upward/downward dynamic EQ, streaming/broadcast delivery compliance telemetry, and 52-bar multi-meter "Astral Convergence" tasks (`M16-1` .. `M16-5`: `audio_detect_tempo` + `autoDetectBpm`, `audio_separate_stems`, `src/core/motif.js` + `motif_develop`/`ostinato`, `multiband-compressor` + `stereo-phaser` + `maxBoostDb`, `includeDelivery` + `audio_auto_master` `profile`, browser live DSP & "Astral Convergence" showcase)
- `docs/codex/milestone-17-restoration-harmonizer-polyrhythm-ir.md` — Spectral audio restoration & cleanup, formant-preserving/shifting audio & multi-voice diatonic audio harmonizer, Bjorklund Euclidean polyrhythms & odd-meter drums & section transitions, algorithmic custom convolution IR synthesizer & portable `audio-ir` & stereo flanger / shimmer reverb DSP, section-aware dynamic auto-mix fader riding, and 56-bar multi-meter "Elysian Resonance" tasks (`M17-1` .. `M17-5`: `audio_clean`, `clip.formantCents`/`preserveFormants` + `audio_harmonize`, `src/core/rhythm.js` + `euclidean`/`transition`, `ir_configure` + `convolution-reverb`/`stereo-flanger`/`shimmer-reverb`, `autoSectionRide`, browser live DSP & "Elysian Resonance" showcase)
- `docs/codex/milestone-18-stem-cache-vocoder-sampler-counterpoint.md` — Content-addressed multi-stem LRU render cache & bounded parallel `OfflineAudioContext` engine, 2-input external-keyed 16–24 band `vocoder` Worklet & COLA STFT `audio_morph`, procedural drum kit & seamless-loop auto-multisampler `sampler_build`, 4-part SATB `voice_lead` & `canon` counterpoint & groove pocket alignment, opt-in 7-band `includeTonalBalance` audit, and 60-bar multi-meter "Hyperion Zenith" tasks (`M18-1` .. `M18-5`: `stemReuseCount`, `vocoder` + `audio_morph`, `sampler_build`, `src/core/counterpoint.js` + `voice_lead`/`canon`/`alignToTrackId`, `includeTonalBalance`, browser live DSP & "Hyperion Zenith" showcase)

---

## 1. Zero-Build Browser ESM Rule (CRITICAL)

- The browser app (`index.html`, `styles/`, `src/**/*.js`) runs **directly on GitHub Pages and static HTTP servers with NO bundler / NO build step**.
- Every `import` inside `src/**/*.js` **MUST use relative URLs with explicit `.js` extensions** (e.g., `import { V2_PPQN } from '../core/constants.js';`).
- **NEVER** import Node built-ins (`node:*`) or `node_modules` bare specifiers inside `src/**/*.js`.
- Node.js packages and `node:*` built-ins are ONLY allowed in `mcp/`, `tools/`, and `tests/`.

---

## 2. Strict Layer Dependency Rules

Enforce one-way dependencies across the 4 layers:

1. **`src/core/*` (Pure Engine-Agnostic Core)**
   - Pure JavaScript ES Modules.
   - **NO DOM** (`window`, `document`, `$()`), **NO Web Audio API** (`AudioContext`, `OfflineAudioContext`, `AudioNode`).
   - Must be directly importable and testable in plain Node.js (`npm run test:unit`).
2. **`src/audio/*` (Route A Web Audio & DSP / Analysis Backend)**
   - May import from `src/core/*` and use standard Web Audio API (`BaseAudioContext`, `OfflineAudioContext`, `AudioWorkletNode`, `AudioBuffer`).
   - **NO DOM** (`document`, UI elements, `$()`). Status/error notifications must use injected callbacks so `src/audio/*` works inside UI-free `tests/headless-runner.html`.
   -Note: Functions serialized into `AudioWorklet` Blob URLs via `.toString()` (such as `truePeakPhases` and `LoudnessMeter` in `src/audio/analysis/loudness.js`) must remain standard named `function` / `class` declarations.
3. **`src/ui/*` and `src/main.js` (Browser Frontend)**
   - Owns DOM rendering, user events, Web MIDI, IndexedDB persistence, and live playback transport.
   - Must preserve existing V1 project import/export compatibility and golden demo WAV output parity (`tests/fixtures/demo-baseline.json`).
4. **`mcp/*` (AI Control MCP Server — Node.js ESM)**
   - Imports `src/core/*` directly for project manipulation and validation.
   - Delegates offline rendering and acoustic measurement through `mcp/backends/backend-interface.mjs` (Route A uses headless Chromium + `tests/headless-runner.html`).

---

## 3. Non-Negotiable Design Decisions

- **Time Resolution (`960 PPQN`)**: `MuseProject IR v2` uses `ppqn: 960` (`V2_PPQN = 960`), which is an exact `80x` integer multiple of legacy V1 (`TICKS_PER_BEAT = 12`). Never introduce rounding errors when converting V1 ticks (`v1Tick * 80`).
- **No Premature `bindings.native`**: Do NOT add native plugin paths, VST3/CLAP binary chunks, or `bindings.native` fields to `MuseProject IR v2`. Tracks hold engine-agnostic `instrument: { patchId, assetId?, articulation?, params? }`, resolved at render time by each backend's `PatchResolver`.
- **Objective Audio Analysis First (Opt-in Masking)**: By default (`includeMasking: false`), `audio_analyze_mix` reports strictly deterministic, objective metrics (ITU-R BS.1770-4 LUFS, 4x FIR True Peak, Sample Peak, RMS, Crest Factor, DC offset, silence/clipping findings, stereo phase correlation, low-band side energy, and 7-band RMS). Time-windowed ERB inter-track masking (`src/audio/analysis/masking.js`) is strictly opt-in (`includeMasking: true`) as diagnostic candidates and must never auto-mutate mix settings.
- **Small, Focused Changes**: Keep PRs scoped to a single Issue (`M2-1`, `M2-2`, etc.), add unit tests in `tests/*.test.mjs` (`node:test` + `node:assert/strict`), and ensure existing tests stay green.

---

## 4. Verification Commands

Run before finishing any task:

```bash
# Fast pure-Node unit tests (always works offline, <1s)
npm run test:unit

# Full test suite (unit tests + Playwright headless Chromium audio parity tests)
npm test

# Syntax check for modified ESM files
node --check src/main.js
```
