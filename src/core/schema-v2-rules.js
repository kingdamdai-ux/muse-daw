// Browser-compatible rules mirrored from docs/project-ir-v2.schema.json.
export const projectV2Rules = {
  type: "object",
  required: ["schema","meta","transport","harmony","tracks","master"],
  additionalProperties: false,
  properties: {
    schema: { const: "muse-daw.project/v2" },
    meta: {
      type: "object",
      required: ["id","title"],
      additionalProperties: false,
      properties: {
        id: { type: "string", minLength: 1, maxLength: 128 },
        title: { type: "string", maxLength: 200 },
        genre: { type: "string", maxLength: 80 },
        createdAt: { type: "string", format: "date-time" },
        updatedAt: { type: "string", format: "date-time" },
        mixTarget: {
          type: "object",
          additionalProperties: false,
          properties: {
            targetLufs: { type: "number", minimum: -36, maximum: -5 },
            maxTruePeakDbtp: { type: "number", minimum: -6, maximum: 0 },
          },
        },
      },
    },
    transport: {
      type: "object",
      required: ["ppqn","initialBpm","initialTimeSignature","totalBars"],
      additionalProperties: false,
      properties: {
        ppqn: { const: 960 },
        initialBpm: { type: "number", minimum: 4, maximum: 1000 },
        initialTimeSignature: { type: "array", prefixItems: [{"type":"integer","minimum":1,"maximum":32},{"type":"integer","enum":[1,2,4,8,16,32]}], minItems: 2, maxItems: 2 },
        totalBars: { type: "integer", minimum: 1, maximum: 4096 },
        groove: { $ref: "#/$defs/grooveSpec" },
        swing: { type: "number", minimum: 0, maximum: 0.5 },
        tempoMap: {
          type: "array",
          items: {
            type: "object",
            required: ["tick","bpm","curve"],
            additionalProperties: false,
            properties: {
              tick: { type: "integer", minimum: 0 },
              bpm: { type: "number", minimum: 4, maximum: 1000 },
              curve: { type: "string", enum: ["step","linear"] },
            },
          },
        },
        timeSignatures: {
          type: "array",
          items: {
            type: "object",
            required: ["bar","numerator","denominator"],
            additionalProperties: false,
            properties: {
              bar: { type: "integer", minimum: 1 },
              numerator: { type: "integer", minimum: 1, maximum: 32 },
              denominator: { type: "integer", enum: [1,2,4,8,16,32] },
            },
          },
        },
      },
    },
    harmony: {
      type: "object",
      required: ["initialKey"],
      additionalProperties: false,
      properties: {
        initialKey: {
          type: "object",
          required: ["root","scale"],
          additionalProperties: false,
          properties: {
            root: { type: "integer", minimum: 0, maximum: 11 },
            scale: { type: "string", enum: ["major","minor","dorian","phrygian","lydian","mixolydian","harmonic_minor","pentatonic_major","pentatonic_minor","off"] },
          },
        },
        modulations: {
          type: "array",
          items: {
            type: "object",
            required: ["bar","root","scale"],
            additionalProperties: false,
            properties: {
              bar: { type: "integer", minimum: 1 },
              root: { type: "integer", minimum: 0, maximum: 11 },
              scale: { type: "string", enum: ["major","minor","dorian","phrygian","lydian","mixolydian","harmonic_minor","pentatonic_major","pentatonic_minor"] },
            },
          },
        },
        chords: {
          type: "array",
          items: {
            type: "object",
            required: ["tick","duration","root","quality"],
            additionalProperties: false,
            properties: {
              tick: { type: "integer", minimum: 0 },
              duration: { type: "integer", minimum: 1 },
              root: { type: "integer", minimum: 0, maximum: 11 },
              quality: { type: "string", minLength: 1, maxLength: 32 },
              bass: { type: "integer", minimum: 0, maximum: 11 },
            },
          },
        },
      },
    },
    sections: {
      type: "array",
      items: {
        type: "object",
        required: ["id","name","startBar","endBar"],
        additionalProperties: false,
        properties: {
          id: { type: "string", minLength: 1 },
          name: { type: "string", maxLength: 80 },
          startBar: { type: "integer", minimum: 1 },
          endBar: { type: "integer", minimum: 1 },
          color: { type: "string", maxLength: 32 },
        },
      },
    },
    assets: {
      type: "object",
      additionalProperties: {
        type: "object",
        required: ["kind","uri"],
        additionalProperties: false,
        properties: {
          kind: { type: "string", enum: ["audio","audio-ir","sfz","wasm-module"] },
          uri: { type: "string", minLength: 1 },
          sha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
          sampleRate: { type: "integer", minimum: 8000, maximum: 192000 },
          channels: { type: "integer", minimum: 1, maximum: 8 },
          durationSec: { type: "number", minimum: 0 },
        },
      },
    },
    buses: {
      type: "array",
      items: {
        type: "object",
        required: ["id","kind","name","gainDb","pan"],
        additionalProperties: false,
        properties: {
          id: { type: "string", minLength: 1 },
          eq: { $ref: "#/$defs/channelStrip/properties/eq" },
          kind: { type: "string", enum: ["group","aux"] },
          outputBusId: { type: "string", minLength: 1 },
          sends: { $ref: "#/$defs/channelStrip/properties/sends" },
          name: { type: "string", maxLength: 80 },
          gainDb: { type: "number", minimum: -120, maximum: 24 },
          pan: { type: "number", minimum: -1, maximum: 1 },
          mute: { type: "boolean" },
          solo: { type: "boolean" },
          automation: {
            type: "object",
            additionalProperties: { $ref: "#/$defs/automationLane" },
          },
          inserts: {
            type: "array",
            items: { $ref: "#/$defs/insertEffect" },
          },
        },
      },
    },
    tracks: {
      type: "array",
      maxItems: 128,
      items: {
        type: "object",
        required: ["id","name","kind","channel","instrument","clips"],
        additionalProperties: false,
        properties: {
          id: { type: "string", minLength: 1 },
          name: { type: "string", maxLength: 80 },
          kind: { type: "string", enum: ["instrument","drum","audio"] },
          groove: { $ref: "#/$defs/grooveSpec" },
          swing: { type: "number", minimum: 0, maximum: 0.5 },
          role: { type: "string" },
          outputBusId: { type: "string" },
          channel: { $ref: "#/$defs/channelStrip" },
          instrument: { $ref: "#/$defs/instrumentSpec" },
          clips: {
            type: "array",
            items: { $ref: "#/$defs/clip" },
          },
          automation: {
            type: "object",
            additionalProperties: { $ref: "#/$defs/automationLane" },
          },
        },
      },
    },
    master: {
      type: "object",
      required: ["gainDb"],
      additionalProperties: false,
      properties: {
        inserts: { type: "array", items: { $ref: "#/$defs/insertEffect" } },
        eq: { $ref: "#/$defs/channelStrip/properties/eq" },
        gainDb: { type: "number", minimum: -120, maximum: 12 },
        automation: {
          type: "object",
          additionalProperties: { $ref: "#/$defs/automationLane" },
        },
        quality: {
          type: "object",
          additionalProperties: false,
          properties: {
            oversample: { type: "string", enum: ["none","2x","4x"] },
            saturation: {
              type: "object",
              required: ["enabled","warmth"],
              additionalProperties: false,
              properties: {
                enabled: { type: "boolean" },
                warmth: { type: "number", minimum: 0, maximum: 100 },
              },
            },
            imager: {
              type: "object",
              required: ["enabled","widthPct"],
              additionalProperties: false,
              properties: {
                enabled: { type: "boolean" },
                widthPct: { type: "number", minimum: 0, maximum: 100 },
              },
            },
          },
        },
        multiband: {
          type: "object",
          additionalProperties: false,
          properties: {
            enabled: { type: "boolean" },
            lowHz: { type: "number", minimum: 20, maximum: 2000 },
            highHz: { type: "number", minimum: 200, maximum: 16000 },
            bands: {
              type: "array",
              minItems: 3,
              maxItems: 3,
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  threshold: { type: "number", minimum: -60, maximum: 0 },
                  ratio: { type: "number", minimum: 1, maximum: 20 },
                  attack: { type: "number", minimum: 0, maximum: 500 },
                  release: { type: "number", minimum: 10, maximum: 1000 },
                  makeup: { type: "number", minimum: -12, maximum: 24 },
                },
              },
            },
          },
        },
        maximizer: {
          type: "object",
          additionalProperties: false,
          properties: {
            enabled: { type: "boolean" },
            thresholdDb: { type: "number", minimum: -36, maximum: 0 },
            ceilingDbtp: { type: "number", minimum: -6, maximum: 0 },
            releaseMs: { type: "number", minimum: 10, maximum: 1000 },
          },
        },
      },
    },
  },
  $defs: {
    pitchCorrectionSpec: {
      type: "object",
      required: ["enabled", "strengthPct"],
      additionalProperties: false,
      properties: {
        enabled: { type: "boolean" },
        strengthPct: { type: "number", minimum: 0, maximum: 100 },
        retuneSpeedMs: { type: "number", minimum: 0, maximum: 200 },
        preserveVibratoPct: { type: "number", minimum: 0, maximum: 100 },
        followProjectKey: { type: "boolean" },
        root: { type: "integer", minimum: 0, maximum: 11 },
        scale: {
          type: "string",
          enum: ["chromatic", "major", "minor", "dorian", "phrygian", "lydian", "mixolydian", "harmonic_minor", "pentatonic_major", "pentatonic_minor"]
        }
      }
    },
    grooveSpec: {
      type: "object", required: ["enabled", "template", "amountPct"], additionalProperties: false,
      properties: {
        enabled: { type: "boolean" },
        template: { type: "string", enum: ["swing-54", "swing-62", "shuffle", "custom"] },
        amountPct: { type: "number", minimum: 0, maximum: 100 },
        steps: { type: "array", minItems: 2, maxItems: 16,
          items: { type: "number", minimum: -0.5, maximum: 0.5 } }
      },
      if: { properties: { template: { const: "custom" } }, required: ["template"] },
      then: { required: ["steps"] }
    },
    eqBand: {
      type: "object",
      required: ["type","freqHz","q","gainDb"],
      additionalProperties: false,
      properties: {
        type: { type: "string", enum: ["highpass","lowpass","peaking","lowshelf","highshelf"] },
        channel: { type: "string", enum: ["stereo","mid","side"] },
        freqHz: { type: "number", minimum: 20, maximum: 20000 },
        q: { type: "number", minimum: 0.1, maximum: 24 },
        gainDb: { type: "number", minimum: -24, maximum: 24 },
      },
    },
    insertEffect: {
      type: "object",
      required: ["id","type","enabled"],
      additionalProperties: false,
      properties: {
        id: { type: "string", minLength: 1 },
        type: { type: "string", minLength: 1 },
        enabled: { type: "boolean" },
        sidechainSourceId: { type: "string", minLength: 1 },
        preset: { type: "string" },
        assetId: { type: "string" },
        params: {
          type: "object",
          additionalProperties: { type: ["number","string","boolean"] },
        },
      },
    },
    channelStrip: {
      type: "object",
      required: ["gainDb","pan","mute","solo"],
      additionalProperties: false,
      properties: {
        gainDb: { type: "number", minimum: -120, maximum: 24 },
        pan: { type: "number", minimum: -1, maximum: 1 },
        mute: { type: "boolean" },
        solo: { type: "boolean" },
        sends: {
          type: "array",
          items: {
            type: "object",
            required: ["busId","gainDb"],
            additionalProperties: false,
            properties: {
              busId: { type: "string", minLength: 1 },
              gainDb: { type: "number", minimum: -120, maximum: 12 },
              preFader: { type: "boolean" },
            },
          },
        },
        eq: {
          type: "object",
          required: ["enabled","bands"],
          additionalProperties: false,
          properties: {
            enabled: { type: "boolean" },
            bands: {
              type: "array",
              maxItems: 8,
              items: { $ref: "#/$defs/eqBand" },
            },
          },
        },
        inserts: {
          type: "array",
          items: { $ref: "#/$defs/insertEffect" },
        },
        sidechain: {
          type: "object",
          additionalProperties: false,
          properties: {
            enabled: { type: "boolean" },
            mode: { type: "string", enum: ["note", "audio"] },
            attackMs: { type: "number", minimum: 0.5, maximum: 100 },
            maxFreqHz: { type: "number", minimum: 40, maximum: 2000 },
            sourceTrackId: { type: "string" },
            depthPct: { type: "number", minimum: 0, maximum: 100 },
            releaseMs: { type: "number", minimum: 20, maximum: 1000 },
          },
        },
      },
    },
    kitPieceMix: {
      type: "object",
      additionalProperties: false,
      properties: {
        gainDb: { type: "number", minimum: -24, maximum: 12 },
        pan: { type: "number", minimum: -1, maximum: 1 },
      },
    },
    samplerZone: {
      type: "object",
      required: [
        "assetId"
      ],
      additionalProperties: false,
      properties: {
        assetId: { type: "string", minLength: 1 },
        rootPitch: { type: "integer", minimum: 0, maximum: 127 },
        lowPitch: { type: "integer", minimum: 0, maximum: 127 },
        highPitch: { type: "integer", minimum: 0, maximum: 127 },
        lowVelocity: { type: "integer", minimum: 1, maximum: 127 },
        highVelocity: { type: "integer", minimum: 1, maximum: 127 },
        gainDb: { type: "number", minimum: -60, maximum: 24 },
        pan: { type: "number", minimum: -1, maximum: 1 },
        tuneCents: { type: "number", minimum: -1200, maximum: 1200 },
        attackMs: { type: "number", minimum: 0, maximum: 2000 },
        releaseMs: { type: "number", minimum: 1, maximum: 5000 },
        endSec: { type: "number", exclusiveMinimum: 0 },
        offsetSec: { type: "number", minimum: 0 },
        loopStartSec: { type: "number", minimum: 0 },
        loopEndSec: { type: "number", exclusiveMinimum: 0 },
        oneShot: { type: "boolean" },
        group: { type: "integer", minimum: 1, maximum: 1024 },
        offBy: { type: "integer", minimum: 1, maximum: 1024 },
        seqLength: { type: "integer", minimum: 1, maximum: 32 },
        seqPosition: { type: "integer", minimum: 1, maximum: 32 },
        velTrackPct: { type: "number", minimum: 0, maximum: 100 },
        trigger: { type: "string", enum: ["attack", "release"] },
        articulation: { type: "string", minLength: 1, maxLength: 32 }
      }
    },
    instrumentSpec: {
      type: "object",
      required: ["patchId"],
      additionalProperties: false,
      properties: {
        zones: { type: "array", minItems: 1, maxItems: 128, items: { $ref: "#/$defs/samplerZone" } },
        patchId: { type: "string", minLength: 1 },
        assetId: { type: "string" },
        articulation: { type: "string" },
        params: {
          type: "object",
          properties: {
            kit: {
              type: "object",
              additionalProperties: false,
              properties: {
                kick: { $ref: "#/$defs/kitPieceMix" },
                sidestick: { $ref: "#/$defs/kitPieceMix" },
                snare: { $ref: "#/$defs/kitPieceMix" },
                "closed-hihat": { $ref: "#/$defs/kitPieceMix" },
                "pedal-hihat": { $ref: "#/$defs/kitPieceMix" },
                "low-tom": { $ref: "#/$defs/kitPieceMix" },
                "open-hihat": { $ref: "#/$defs/kitPieceMix" },
                "mid-tom": { $ref: "#/$defs/kitPieceMix" },
                crash: { $ref: "#/$defs/kitPieceMix" },
                "high-tom": { $ref: "#/$defs/kitPieceMix" },
                ride: { $ref: "#/$defs/kitPieceMix" },
              },
            },
          },
          additionalProperties: { type: ["number","string","boolean"] },
        },
      },
    },
    noteEvent: {
      type: "object",
      required: ["tick","duration","pitch","velocity"],
      additionalProperties: false,
      properties: {
        id: { type: "string" },
        tick: { type: "integer", minimum: 0 },
        duration: { type: "integer", minimum: 1 },
        pitch: { type: "integer", minimum: 0, maximum: 127 },
        velocity: { type: "integer", minimum: 1, maximum: 127 },
        probability: { type: "number", minimum: 0, maximum: 100 },
        articulation: { type: "string" },
        pan: { type: "number", minimum: -1, maximum: 1 },
        glideCents: { type: "number", minimum: -2400, maximum: 2400 },
        brightness: { type: "number", minimum: 0, maximum: 1 },
        pressure: { type: "number", minimum: 0, maximum: 1 },
        detuneCents: { type: "number", minimum: -1200, maximum: 1200 },
      },
    },
    automationLane: {
      type: "object",
      required: ["points"],
      additionalProperties: false,
      properties: {
        points: {
          type: "array",
          items: {
            type: "object",
            required: ["tick","value"],
            additionalProperties: false,
            properties: {
              tick: { type: "integer", minimum: 0 },
              value: { type: "number" },
              interp: { type: "string", enum: ["step","linear","bezier"] },
            },
          },
        },
      },
    },
    clip: {
      type: "object",
      required: ["id","startTick","durationTicks"],
      additionalProperties: false,
      properties: {
        id: { type: "string", minLength: 1 },
        name: { type: "string", maxLength: 80 },
        startTick: { type: "integer", minimum: 0 },
        durationTicks: { type: "integer", minimum: 1 },
        notes: {
          type: "array",
          items: { $ref: "#/$defs/noteEvent" },
        },
        audioAssetId: { type: "string" },
        pitchCents: { type: "number", minimum: -2400, maximum: 2400 },
        formantCents: { type: "number", minimum: -1200, maximum: 1200 },
        preserveFormants: { type: "boolean" },
        reverse: { type: "boolean" },
        pan: { type: "number", minimum: -1, maximum: 1 },
        warp: { type: "boolean" },
        stretchRatio: { type: "number", minimum: 0.25, maximum: 4 },
        sourceBpm: { type: "number", minimum: 20, maximum: 400 },
        loop: { type: "boolean" },
        audioOffsetSec: { type: "number", minimum: 0 },
        gainDb: { type: "number", minimum: -60, maximum: 24 },
        pitchCorrection: { $ref: "#/$defs/pitchCorrectionSpec" },
        fadeShape: { type: "string", enum: ["linear", "equal_power", "s_curve"] },
        fadeInSec: { type: "number", minimum: 0, maximum: 30 },
        fadeOutSec: { type: "number", minimum: 0, maximum: 30 },
        controllers: {
          type: "object",
          additionalProperties: { $ref: "#/$defs/automationLane" },
        },
      },
    },
  },
};
