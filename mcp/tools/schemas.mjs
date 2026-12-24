import { projectV2Rules } from '../../src/core/schema-v2-rules.js';

const { transport, harmony, tracks, buses, master, sections } = projectV2Rules.properties;
const defs = projectV2Rules.$defs;
const fields = ({ properties }, ...keys) => Object.fromEntries(keys.map(key => [key, properties[key]]));
const object = (properties = {}, required = []) => ({
  type: 'object', properties, required, additionalProperties: false,
});
const array = items => ({ type: 'array', items });
const choice = (...values) => ({ type: 'string', enum: values });
const string = { type: 'string', minLength: 1 };
const integer = { type: 'integer', minimum: 0 };
const bar = { type: 'integer', minimum: 1 };
const positive = { type: 'number', exclusiveMinimum: 0 };
const boolean = { type: 'boolean' };
const position = { bar, beat: { type: 'number', minimum: 1 } };
const range = { startBar: bar, endBar: bar };
const clip = { trackId: string, ...range };
const compSegment = { ...range, beat: position.beat, endBeat: position.beat, sourceTrackId: string };
const comp = { targetTrackId: string, name: string, patchId: string, muteSources: boolean, mode: choice('replace_range', 'merge') };
const compSegments = items => ({ ...array(items), minItems: 1, maxItems: 128 });
const analysis = { ...range, includeSections: boolean, includeBarMetrics: boolean, includeDelivery: boolean, includeStems: boolean, includeMasking: boolean };
const action = choice('create', 'load', 'save', 'snapshot', 'restore');
const note = object(
  { ...defs.noteEvent.properties, ...position, durationBeats: positive }, ['pitch', 'velocity'],
);
note.allOf = [
  { anyOf: [{ required: ['tick'] }, { required: ['bar'] }] },
  { anyOf: [{ required: ['duration'] }, { required: ['durationBeats'] }] },
];
const point = object({ ...defs.automationLane.properties.points.items.properties, ...position }, ['value']);
point.anyOf = [{ required: ['tick'] }, { required: ['bar'] }];

export const editingTools = {
  arrangement_edit: ['editArrangement', 'Insert, remove or copy bars across the whole arrangement.',
    object({ action: choice('insert_bars', 'delete_bars', 'duplicate_range'), ...range,
      barCount: { ...bar, maximum: 128 }, targetBar: bar, repeatCount: { ...bar, maximum: 32 } }, ['action', 'startBar'])],
  arrangement_set_structure: ['setArrangementStructure', 'Set bars, tempo, meter, key, sections, and chords.',
    object({
      ...fields(transport, 'swing', 'groove', 'totalBars', 'initialBpm', 'tempoMap', 'initialTimeSignature', 'timeSignatures'),
      ...fields(harmony, 'initialKey', 'modulations', 'chords'),
      sections,
    })],
  track_configure: ['configureTrack', 'Add, update, or remove an instrument, drum, or audio track.',
    object({
      ...fields(tracks.items, 'swing', 'groove', 'name', 'kind', 'role', 'outputBusId', 'instrument'),
      trackId: string, action: choice('add', 'update', 'remove'),
    }, ['action'])],
  clip_generate: ['generateClipPattern', 'Compose a part from the current chords, keys and meter.',
    object({ ...clip, mode: choice('merge', 'replace_range'), pattern: choice('chords', 'arpeggio', 'bassline', 'drums', 'melody', 'countermelody', 'motif_develop', 'ostinato', 'euclidean', 'transition'),
      seed: { type: 'integer' }, density: { type: 'number', minimum: 0.1, maximum: 1 },
      contour: choice('arch', 'ascending', 'descending', 'wave'), referenceTrackId: string,
      motifStartBar: bar, motifEndBar: bar, variation: choice('sequence','call_response','embellish'),
      voicing: choice('close', 'open', 'drop2', 'shell', 'quartal', 'spread'), rhythm: choice('whole', 'half', 'syncopated', 'offbeat', 'strum'),
      strumTicks: { ...integer, maximum: 120 }, sustainPedal: boolean, registerMidi: { ...integer, minimum: 24, maximum: 96 },
      velocity: note.properties.velocity, articulation: string, direction: choice('up', 'down', 'upDown', 'chordOrder'),
      rateBeats: positive, octaves: { ...integer, minimum: 1, maximum: 4 }, gatePct: { type: 'number', minimum: 10, maximum: 100 },
      style: choice('root', 'octave', 'offbeat', 'walking', 'syncopated', 'four_on_floor', 'pop_rock', 'breakbeat', 'half_time','dnb','trap_halftime','jazz_ride','cinematic_taiko'),
      pulses:{ ...bar, maximum:64 }, steps:{ ...bar, maximum:64 }, rotation:{ ...integer, maximum:63 },
      stepBeats:positive, accentPct:{ type:'number', minimum:0, maximum:100 },
      pitches:{ ...array({ ...integer, maximum:127 }), minItems:1, maxItems:64 },
      fillStyle:choice('tom_cascade','snare_roll','syncopated_kick','none'),
      transitionKind:choice('snare_buildup','riser_swell','crash_impact','harmonic_pickup'),
      fillEveryBars: { ...integer, maximum: 32 }, ghostNotes: boolean,
      humanize: object({ timingTicks: integer, velocityRange: integer, seed: { type: 'integer' } }),
    }, ['trackId', 'startBar', 'endBar', 'pattern'])],
  clip_transform: ['transformClips', 'Repeat or transform an inclusive bar range on one track.',
    object({ ...clip, targetStartBar: bar, targetTrackId: string,
      diatonicSteps: { type:'integer', minimum:-14, maximum:14 }, avoidClashes: boolean, invert: boolean,
      invertPivotMidi: { ...integer, maximum:127 }, snapToScale: boolean, retrograde: boolean,
      timeScale: { type:'number', minimum:.25, maximum:4 }, octaveDoubling: { type:'integer', minimum:-2, maximum:2 }, repeatCount: { type: 'integer', minimum: 1, maximum: 64 },
      mode: choice('replace_range', 'merge'), transposeSemitones: { type: 'integer' },
      velocityScale: { type: 'number', minimum: 0 }, velocityOffset: { type: 'number' },
      quantizeGridBeats: positive, quantizeStrength: { type: 'number', minimum: 0, maximum: 1 } },
    ['trackId', 'startBar', 'endBar'])],
  clip_write: ['writeClipNotes', 'Write notes and controller lanes (e.g. cc64). Bars and beats are one-based; ticks are absolute.',
    object({
      ...clip, mode: choice('replace_range', 'merge'), notes: array(note),
      controllers: {
        type: 'object',
        additionalProperties: { anyOf: [array(point), object({ points: array(point) }, ['points'])] },
      },
      humanize: object({ timingTicks: integer, velocityRange: integer, seed: { type: 'integer' } }),
    }, ['trackId', 'startBar', 'endBar'])],
  automation_write: ['writeAutomation', 'Write track, bus, or master automation at absolute ticks.',
    { ...object({
      targetId: string, param: string, points: array({ ...point, anyOf: [{ required: ['tick'] }, { required: ['bar'] }] }),
      generator: object({ ...range, shape: choice('sine','triangle','saw_up','saw_down','square','ramp','exp_rise','exp_fall','s_curve'),
        minValue: { type: 'number' }, maxValue: { type: 'number' }, rateBeats: positive,
        phaseDeg: { type: 'number', minimum: 0, maximum: 360 }, dutyCycle: { type: 'number', minimum: 0.05, maximum: 0.95 },
        stepsPerCycle: { ...integer, minimum: 4, maximum: 64 } }, ['startBar','endBar','shape','minValue','maxValue']),
      clearRange: object({ startTick: integer, endTick: integer }, ['startTick', 'endTick']),
    }, ['targetId', 'param']), anyOf: [{ required: ['points'] }, { required: ['generator'] }] }],
  bus_configure: ['configureBus', 'Create or update a group or aux bus.',
    object({ ...fields(buses.items, 'outputBusId', 'sends', 'eq', 'kind', 'name', 'gainDb', 'pan', 'mute', 'solo', 'inserts'), busId: string })],
  mixer_set_channel: ['setChannelStrip', 'Set gain, pan, mute, solo, EQ, inserts, sends, or sidechain.',
    object({ trackId: string, ...defs.channelStrip.properties }, ['trackId'])],
  master_set_chain: ['setMasterChain', 'Set master gain, quality, up to eight parametric EQ bands, multiband compression, or maximizer.',
    object(fields(master, 'inserts', 'gainDb', 'eq', 'quality', 'multiband', 'maximizer'))],
};

const batchOperation = array({
  oneOf: Object.entries(editingTools).map(([name, [command, , schema]]) => ({
    anyOf: [
      object({ command: { const: command }, params: schema }, ['command', 'params']),
      object({ tool: { const: name }, arguments: schema }, ['tool', 'arguments']),
    ],
  })),
});

// Publish self-contained tool schemas with only the IR fields each tool accepts.
function inlineReferences(schema) {
  if (Array.isArray(schema)) return schema.map(inlineReferences);
  if (!schema || typeof schema !== 'object') return schema;
  if (schema.$ref) return inlineReferences(schema.$ref.split('/').slice(1).reduce((node, key) => node[key], projectV2Rules));
  return Object.fromEntries(Object.entries(schema).map(([key, value]) => [key, inlineReferences(value)]));
}

export const toolSchemas = [
  ['project_manage', 'Create, load, save, snapshot, or restore the current project.',
    { ...object({ action, title: { type: 'string' }, path: string, snapshotId: string, bundleAssets: boolean }, ['action']),
      allOf: [
        { if: { properties: { action: choice('load', 'save') } }, then: { required: ['path'] } },
        { if: { properties: { action: choice('restore') } }, then: { required: ['snapshotId'] } },
      ] }],
  ['project_get_overview', 'Read the arrangement and track summaries without individual notes.',
    object({ includeBarSummary: boolean })],
  ['catalog_search_sounds', 'Search the Route A built-in patches and their available parameters.',
    object({ query: { type: 'string' }, patchId: string, includeSynthParams: boolean, paramQuery: { type: 'string' },
      maxSynthParams: { ...bar, maximum: 256 }, category: string, kind: choice('instrument', 'drum', 'ir', 'effect') })],
  ['sampler_configure', 'Play local WAV or FLAC samples across pitch and velocity zones.',
    object({ trackId: string, zones: { ...defs.instrumentSpec.properties.zones,
      items: object({ path: string, ...defs.samplerZone.properties }, ['path']) } }, ['trackId', 'zones'])],
  ['ir_configure', 'Synthesize or import a portable impulse response for an Aux bus.',
    object({ busId:string, name:string, gainDb:{type:'number',minimum:-120,maximum:24}, path:string,
      space:choice('hall','plate','chamber','cathedral','spring'), seed:{type:'integer'}, dryRun:boolean,
      decaySec:{type:'number',minimum:.15,maximum:12}, preDelayMs:{type:'number',minimum:0,maximum:200},
      sizePct:{type:'number',minimum:10,maximum:100}, dampingHz:{type:'number',minimum:800,maximum:18000},
      lowDecayRatio:{type:'number',minimum:.4,maximum:1.8}, widthPct:{type:'number',minimum:0,maximum:100},
      lowCutHz:{type:'number',minimum:20,maximum:1000}, highCutHz:{type:'number',minimum:1000,maximum:20000},
      mixPct:{type:'number',minimum:0,maximum:100} })],
  ['audio_harmonize', 'Create phase-linked harmony audio tracks or preview pitch targets.',
    { ...object({ path:string, assetId:string, sourceTrackId:string, ...range, avoidClashes:boolean,
      voicing:choice('thirds','triad','choir_4part','octave_double'), outputBusId:string, namePrefix:string, dryRun:boolean,
      voices:{ ...array(object({ diatonicSteps:{ type:'integer', minimum:-14, maximum:14 },
        semitones:{ type:'number', minimum:-24, maximum:24 }, ...fields(defs.clip,'formantCents','pan'),
        gainDb:{ type:'number', minimum:-36, maximum:12 }, detuneCents:{ type:'number', minimum:-50, maximum:50 },
        timingMs:{ type:'number', minimum:-40, maximum:40 } })), minItems:1, maxItems:4 } }),
      anyOf:[{ required:['path'] },{ required:['assetId'] },{ required:['sourceTrackId'] }] }],
  ['audio_clean', 'Restore an audio take or preview objective cleanup metrics.',
    { ...object({ path:string, assetId:string, trackId:string, clipId:string, ...range, removeDc:boolean,
      highpassHz:{ type:'number', minimum:0, maximum:400 }, declip:boolean,
      clipThreshold:{ type:'number', minimum:.7, maximum:1 }, declick:boolean,
      clickSensitivity:{ type:'number', minimum:0, maximum:1 }, denoiseDb:{ type:'number', minimum:0, maximum:30 },
      noiseProfileSec:{ ...array({ type:'number', minimum:0 }), minItems:2, maxItems:2 },
      trimSilenceDb:{ type:'number', minimum:-90, maximum:-20 }, padMs:{ type:'number', minimum:0, maximum:250 },
      mode:choice('replace_range','merge'), dryRun:boolean }),
      anyOf:[{ required:['path'] },{ required:['assetId'] },{ required:['trackId'] }] }],
  ['audio_separate_stems', 'Separate a mix into aligned 24-bit audio tracks or preview their energy.',
    { ...object({ path: string, assetId: string, mode: choice('2stem_hpss','3stem','4stem_spatial'),
      bassCutoffHz: { type: 'number', minimum: 60, maximum: 350 }, startBar: bar, outputBusId: string,
      muteSourceTrackId: string, namePrefix: string, dryRun: boolean }),
      anyOf: [{ required: ['path'] }, { required: ['assetId'] }] }],
  ['audio_detect_tempo', 'Detect tempo, beats and meter. Optionally align transport and a warped clip.',
    { ...object({ path: string, assetId: string, minBpm: { type: 'number', minimum: 30, maximum: 300 },
      maxBpm: { type: 'number', minimum: 40, maximum: 320 }, preferredBpm: { type: 'number', minimum: 30, maximum: 300 },
      applyToTransport: boolean, applyMeter: boolean, dryRun: boolean,
      alignClip: object({ trackId: string, startBar: bar, beat: position.beat, durationBeats: positive,
        alignToDownbeat: boolean, mode: choice('replace_range', 'merge') }, ['trackId']) }),
      anyOf: [{ required: ['path'] }, { required: ['assetId'] }] }],
  ['audio_to_midi', 'Transcribe monophonic audio or extract a sixteenth-note groove. Use dryRun to preview.',
    { ...object({ path: string, assetId: string, mode: choice('melodic', 'drums', 'groove_only'),
      sensitivity: { type: 'number', minimum: 0, maximum: 1 }, maxHits: { ...bar, maximum: 256 }, targetTrackId: string,
      patchId: string, name: string, startBar: bar, autoDetectBpm: boolean, sourceBpm: { type: 'number', minimum: 20, maximum: 400 },
      minFreqHz: { type: 'number', minimum: 20, maximum: 2000 }, maxFreqHz: { type: 'number', minimum: 80, maximum: 4200 },
      clarityThreshold: { type: 'number', minimum: 0.5, maximum: 0.99 }, minNoteMs: { type: 'number', minimum: 20, maximum: 1000 },
      includeDetune: boolean, snapToKey: boolean, extractGroove: boolean, grooveSteps: { ...integer, minimum: 2, maximum: 16 },
      applyGrooveTrackIds: array(string), insertMode: choice('replace_range', 'merge'), dryRun: boolean }),
      anyOf: [{ required: ['path'] }, { required: ['assetId'] }] }],
  ['audio_slice', 'Detect attacks or grid cuts and create shared sample zones or timeline clips.',
    { ...object({ path: string, assetId: string, trackId: string, target: choice('sampler', 'timeline'),
      mode: choice('transients', 'grid'), sensitivity: { type: 'number', minimum: 0, maximum: 1 },
      minSliceMs: { type: 'number', minimum: 20, maximum: 2000 }, maxSlices: { ...bar, maximum: 64 },
      sliceBeats: positive, autoDetectBpm: boolean, sourceBpm: { type: 'number', minimum: 20, maximum: 400 },
      startBar: bar, rootStartPitch: { ...integer, maximum: 115 }, oneShot: boolean, writeMidiPattern: boolean,
      insertMode: choice('replace_range', 'merge'), dryRun: boolean }),
      anyOf: [{ required: ['path'] }, { required: ['assetId'] }] }],
  ['track_comp', 'Assemble ordered audio or MIDI takes in one undoable edit.',
    object({ ...comp, crossfadeMs: { type: 'number', minimum: 0, maximum: 500 }, alignToTimeline: boolean,
      ...fields(defs.clip, 'fadeShape'), segments: compSegments(object({ ...compSegment, path: string, assetId: string,
        ...fields(defs.clip, 'pitchCorrection', 'audioOffsetSec', 'gainDb', 'pitchCents', 'formantCents', 'preserveFormants') }, ['startBar', 'endBar'])) }, ['segments'])],
  ['track_bounce', 'Resample one track or group into a timeline audio clip in one edit.',
    object({ sourceId: string, ...range, targetTrackId: string, targetStartBar: bar, mode: choice('post_fader', 'pre_fader', 'dry'),
      insertMode: choice('replace_range', 'merge'), muteSource: boolean, name: string }, ['sourceId'])],
  ['audio_pitch_correct', 'Measure and correct monophonic timeline clips. Standalone audio requires dryRun.',
    object({ ...defs.pitchCorrectionSpec.properties, trackId: string, clipId: string, ...range, path: string, assetId: string, dryRun: boolean })],
  ['audio_clip_write', 'Place a local WAV or FLAC on an audio track. The default duration is the remaining source length.',
    { ...object({ trackId: string, path: string, assetId: string, startBar: bar, beat: position.beat,
      durationBeats: positive, mode: choice('merge', 'replace_range'),
      autoDetectBpm: boolean, ...fields(defs.clip, 'pitchCorrection', 'warp', 'stretchRatio', 'sourceBpm', 'loop', 'pitchCents', 'formantCents', 'preserveFormants', 'reverse', 'pan', 'audioOffsetSec', 'gainDb', 'fadeInSec', 'fadeOutSec', 'fadeShape') }, ['trackId', 'startBar']), anyOf: [{ required: ['path'] }, { required: ['assetId'] }] }],
  ['midi_import', 'Import a local format 0 or 1 MIDI file at 960 PPQN.',
    object({ path: string, targetTrackId: string, startBar: bar, mode: choice('append_tracks', 'merge', 'replace_range'),
      importTransport: boolean, importHarmony: boolean, transposeSemitones: { type: 'integer' } }, ['path'])],
  ['harmony_plan', 'Generate functional chords or estimate harmony from MIDI or polyphonic audio.',
    object({ mode: choice('generate','infer_midi','detect_audio'), ...range, replaceMode: choice('replace_range','replace_all'),
      applyKey: boolean, dryRun: boolean, style: choice('pop','royal_road','jazz_ii_v_i','neo_soul','cinematic','andalusian','city_pop'),
      extensionLevel: choice('triads','sevenths','extended'), harmonicRhythmBars: { type: 'number', enum: [0.5,1,2] },
      secondaryDominants: boolean, tritoneSub: boolean, modalInterchange: boolean, cadence: choice('authentic','plagal','deceptive','half'),
      seed: { type: 'integer' }, trackIds: array(string), harmonicRhythmBeats: positive, path: string, assetId: string,
      autoDetectBpm: boolean, sourceBpm: { type: 'number', minimum: 20, maximum: 400 } }, ['mode'])],
  ['harmony_analyze', 'Read note ranges, scale and chord membership and dissonances.', object({ ...range, trackIds: array(string) })],
  ['clip_read', 'Read notes and controller points in a one-based inclusive bar range.',
    object(clip, ['trackId', 'startBar', 'endBar'])],
  ['project_batch_edit', 'Apply operations atomically as one command history entry.',
    object({ operations: batchOperation }, ['operations'])],
  ['audio_analyze_mix', 'Render and measure loudness, peaks, stereo and seven RMS bands. Optionally report sections and spectral masking candidates.',
    object(analysis)],
  ['audio_ab_compare', 'Measure the same range in a snapshot and the current project; return current minus baseline.',
    object({ baselineSnapshotId: string, ...range }, ['baselineSnapshotId'])],
  ['audio_compare_reference', 'Analyze a local WAV or FLAC reference without storing it, and return loudness-normalized 7-band spectral, LRA, crest, and stereo deltas (current minus reference).',
    object({ referencePath: string, ...range, maxSeconds: positive }, ['referencePath'])],
  ['audio_auto_mix', 'Balance audible tracks by role, filter lows and address masking in one undoable edit.',
    object({ ...range, targetHeadroomDbtp: { type: 'number', minimum: -18, maximum: -3 },
      balanceRoles: boolean, autoHighpass: boolean, autoMonoBass: boolean, autoDeEss: boolean, autoSectionRide:boolean, maxRideDb:{type:'number',minimum:.5,maximum:6}, unmask: boolean,
      maxDynamicEqTracks: { ...integer, maximum: 16 } })],
  ['audio_auto_master', 'Match loudness and true peak in one undoable edit, optionally matching a WAV or FLAC reference.',
    object({ ...range, profile: choice('streaming','apple_music','ebu_r128','club_loud','dynamic_film'), glueMultiband: boolean, warmthPct: { type: 'number', minimum: 0, maximum: 100 }, targetLufs: { type: 'number', minimum: -24, maximum: -6 },
      ceilingDbtp: { type: 'number', minimum: -6, maximum: -0.1 }, referencePath: string,
      toneMatchStrength: { type: 'number', minimum: 0, maximum: 1 },
      sideHighpassHz: { type: 'number', minimum: 20, maximum: 300 } })],
  ['audio_export', 'Write audio, a stem ZIP, or Standard MIDI to a local output path.',
    object({ outputPath: string, format: choice('wav16', 'wav24_48k', 'wav32f', 'mp3', 'flac24', 'midi'),
      stems: boolean, includeReturns: boolean, stemMode: choice('tracks', 'buses'), dither: boolean, ...range }, ['outputPath', 'format'])],
  ['browser_preview_sync', 'Send the current project and optional transport changes to local browser previews.',
    object({ play: boolean, seekBar: bar })],
  ...Object.entries(editingTools).map(([name, [, description, schema]]) => [name, description, schema]),
].map(([name, description, schema]) => ({ name, description, inputSchema: inlineReferences(schema) }));

// Keep tool names stable while advertising the limits of the offline reference host.
export const clapToolSchemas = toolSchemas.filter(tool => !['ir_configure', 'audio_harmonize', 'audio_separate_stems', 'audio_pitch_correct', 'audio_slice', 'track_bounce', 'audio_auto_mix', 'sampler_configure', 'audio_clip_write', 'audio_auto_master'].includes(tool.name)).map(tool => {
  switch (tool.name) {
    case 'track_comp':
      return { ...tool, description: 'Assemble MIDI takes.', inputSchema: object({ ...comp,
        segments: compSegments(object(compSegment, ['startBar', 'endBar', 'sourceTrackId'])) }, ['segments']) };
    case 'harmony_plan': {
      const { assetId, ...properties } = tool.inputSchema.properties;
      return { ...tool, inputSchema: object(properties, ['mode']) };
    }
    case 'audio_clean': {
      const { assetId, trackId, clipId, startBar, endBar, mode, ...properties } = tool.inputSchema.properties;
      return { ...tool, inputSchema:object({ ...properties, dryRun:{ ...boolean, const:true } },['path','dryRun']) };
    }
    case 'audio_detect_tempo':
    {
      const { assetId, alignClip, ...properties } = tool.inputSchema.properties;
      return { ...tool, inputSchema: object(properties, ['path']) };
    }
    case 'audio_to_midi': {
      const { assetId, ...properties } = tool.inputSchema.properties;
      return { ...tool, inputSchema: object(properties, ['path']) };
    }
    case 'catalog_search_sounds':
      return { ...tool, description: 'Search locally registered CLAP instruments by patch ID, name or category.' };
    case 'audio_analyze_mix':
      return {
        ...tool,
        description: 'Measure the CLAP master WAV over inclusive bars (default: full song). Set includeStems=true to measure all unmuted tracks before master gain, regardless of solo. No masking.',
        inputSchema: object({ ...range, includeSections: boolean, includeBarMetrics: boolean, includeDelivery: boolean, includeStems: boolean,
          includeMasking: { ...boolean, const: false } }),
      };
    case 'audio_ab_compare':
      return { ...tool, description: 'Compare CLAP master measurements over the same bars. Both projects must support CLAP WAV export. Returns current minus snapshot.' };
    case 'audio_export':
      return {
        ...tool,
        description: 'Export MIDI or full 48 kHz 24-bit CLAP WAV (1–32 tracks using one registered plugin, up to 128 bars / 600 seconds, static gain, pan, mute and solo). Extended arrangements use v4, v5 (macro1..macro8), or v9 (note expression and normalized synth:* parameters) with 2.5 seconds of release. For WAV, stems=true writes a ZIP of all unmuted tracks before master gain, regardless of solo.',
        inputSchema: object({ outputPath: string, format: choice('wav24_48k', 'midi'),
          stems: boolean, ...range }, ['outputPath', 'format']),
      };
    default:
      return tool;
  }
});
