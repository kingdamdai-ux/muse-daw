#include <algorithm>
#include <clap/clap.h>
#include <array>
#include <cmath>
#include <cstring>
#include <new>
#include <cstdio>
#include <cstdlib>

namespace {
const char *const features[] = {CLAP_PLUGIN_FEATURE_INSTRUMENT, CLAP_PLUGIN_FEATURE_SYNTHESIZER, nullptr};
const clap_plugin_descriptor_t descriptor = {
    CLAP_VERSION, "org.muse-daw.test.sine", "Muse Reference Sine", "muse-daw",
    "", "", "", "1.0", "Offline test instrument", features
};

const clap_plugin_note_ports_t notes = {
    [](const clap_plugin_t *, bool input) -> uint32_t { return input ? 1 : 0; },
    [](const clap_plugin_t *, uint32_t index, bool input, clap_note_port_info_t *info) {
        if (!input || index) return false;
        *info = {0, CLAP_NOTE_DIALECT_CLAP, CLAP_NOTE_DIALECT_CLAP, "Notes"};
        return true;
    }
};

const clap_plugin_audio_ports_t audio = {
    [](const clap_plugin_t *, bool input) -> uint32_t { return input ? 0 : 1; },
    [](const clap_plugin_t *, uint32_t index, bool input, clap_audio_port_info_t *info) {
        if (input || index) return false;
        *info = {0, "Stereo", CLAP_AUDIO_PORT_IS_MAIN, 2, CLAP_PORT_STEREO, CLAP_INVALID_ID};
        return true;
    }
};

struct Voice {
    int32_t id;
    int16_t key;
    double level, step;
    uint64_t age;
    double phase = 0, pan = 0.5, brightness = 0, pressure = 0;
    bool gliding = false;
};

struct Sine {
    std::array<Voice, 256> voices{};
    size_t count = 0;
    double rate = 0;
    std::array<double, 3> macros{};

    void parameter(const clap_event_header_t *e) {
        if (e->size < sizeof(clap_event_param_value_t)) return;
        const auto &param = *reinterpret_cast<const clap_event_param_value_t *>(e);
        if (param.param_id < macros.size()) macros[param.param_id] = param.value;
    }
    bool offline = false;

    static Sine &get(const clap_plugin_t *p) { return *static_cast<Sine *>(p->plugin_data); }

    bool event(const clap_event_note_t &note) {
        if (note.header.type == CLAP_EVENT_NOTE_ON) {
            if (count == voices.size()) return false;
            const double hz = 440.0 * std::exp2((note.key - 69) / 12.0);
            voices[count++] = {note.note_id, note.key, 0.25 * note.velocity,
                               6.283185307179586 * hz / rate, 0};
        } else {
            for (size_t i = count; i > 0; --i) {
                const Voice &v = voices[i - 1];
                if ((note.note_id < 0 || note.note_id == v.id) && (note.key < 0 || note.key == v.key))
                    voices[i - 1] = voices[--count];
            }
        }
        return true;
    }

    static clap_process_status process(const clap_plugin_t *p, const clap_process_t *block) {
        auto &s = get(p);
        auto **out = block->audio_outputs[0].data32;
        if (!out) return CLAP_PROCESS_ERROR;
        const auto *events = block->in_events;
        const auto n = events->size(events);
        uint32_t next = 0;
        for (uint32_t frame = 0; frame < block->frames_count; ++frame) {
            while (next < n) {
                const auto *e = events->get(events, next);
                if (e->time > frame) break;
                ++next;
                if (e->space_id == CLAP_CORE_EVENT_SPACE_ID && e->type == CLAP_EVENT_PARAM_VALUE) s.parameter(e);
                if (e->space_id == CLAP_CORE_EVENT_SPACE_ID && e->type == CLAP_EVENT_NOTE_EXPRESSION &&
                    e->size >= sizeof(clap_event_note_expression_t)) {
                    const auto &tuning = *reinterpret_cast<const clap_event_note_expression_t *>(e);
                    for (size_t i = 0; i < s.count; ++i) {
                        auto &v = s.voices[i];
                        if (v.id != tuning.note_id || v.key != tuning.key) continue;
                        switch (tuning.expression_id) {
                            case CLAP_NOTE_EXPRESSION_TUNING:
                                v.gliding = v.age > 0;
                                v.step = 6.283185307179586 * 440 * std::exp2((v.key - 69 + tuning.value) / 12) / s.rate;
                                break;
                            case CLAP_NOTE_EXPRESSION_PAN: v.pan = tuning.value; break;
                            case CLAP_NOTE_EXPRESSION_PRESSURE: v.pressure = tuning.value; break;
                            case CLAP_NOTE_EXPRESSION_BRIGHTNESS: v.brightness = tuning.value; break;
                        }
                    }
                    continue;
                }
                if (e->space_id != CLAP_CORE_EVENT_SPACE_ID ||
                    (e->type != CLAP_EVENT_NOTE_ON && e->type != CLAP_EVENT_NOTE_OFF &&
                     e->type != CLAP_EVENT_NOTE_CHOKE)) continue;
                if (e->size < sizeof(clap_event_note_t) ||
                    !s.event(*reinterpret_cast<const clap_event_note_t *>(e))) return CLAP_PROCESS_ERROR;
            }
            double left = 0, right = 0;
            for (size_t i = 0; i < s.count; ++i) {
                auto &v = s.voices[i];
                // Preserve exact fixed-pitch samples until tuning changes mid-note.
                const auto phase = v.gliding ? v.phase : v.step * static_cast<double>(v.age);
                ++v.age;
                v.phase = phase + v.step;
                double wave = std::cos(phase);
                if (s.macros[0]) wave += s.macros[0] * 0.5 * std::cos(3 * phase);
                if (s.macros[1]) wave *= 1 - 0.5 * s.macros[1] * (1 - std::cos(phase / 64));
                if (s.macros[2]) wave += 0.4 * s.macros[2] * std::cos(2 * phase);
                if (v.brightness) wave += 0.35 * v.brightness * std::cos(4 * phase);
                const double sample = v.level * wave * (1 + 0.5 * v.pressure);
                const double angle = v.pan * 1.5707963267948966;
                left += sample * (v.pan == 0.5 ? 1 : v.pan == 1 ? 0 : std::sqrt(2.) * std::cos(angle));
                right += sample * (v.pan == 0.5 ? 1 : v.pan == 0 ? 0 : std::sqrt(2.) * std::sin(angle));
            }
            out[0][frame] = static_cast<float>(left);
            out[1][frame] = static_cast<float>(right);
        }
        return next == n ? CLAP_PROCESS_CONTINUE : CLAP_PROCESS_ERROR;
    }

    static const void *extension(const clap_plugin_t *, const char *id) {
        static const clap_plugin_render_t mode = {
            [](const clap_plugin_t *) { return false; },
            [](const clap_plugin_t *p, clap_plugin_render_mode m) {
                get(p).offline = m == CLAP_RENDER_OFFLINE;
                return get(p).offline;
            }
        };
        static const clap_plugin_params_t params = {
            [](const clap_plugin_t *) -> uint32_t { return 3; },
            [](const clap_plugin_t *, uint32_t i, clap_param_info_t *info) {
                if (i >= 3) return false;
                *info = {};
                info->id = i;
                info->flags = CLAP_PARAM_IS_AUTOMATABLE;
                info->max_value = 1;
                if (i == 2) std::strcpy(info->module, "Tone");
                std::strcpy(info->name, i == 2 ? "HarmonicTilt" : i ? "Macro 2" : "Macro 1");
                return true;
            },
            [](const clap_plugin_t *p, clap_id i, double *value) {
                if (i >= 3) return false;
                *value = get(p).macros[i];
                return true;
            },
            [](const clap_plugin_t *, clap_id i, double value, char *text, uint32_t size) {
                return i < 3 && std::snprintf(text, size, "%.4f", value) < static_cast<int>(size);
            },
            [](const clap_plugin_t *, clap_id i, const char *text, double *value) {
                char *end;
                *value = std::strtod(text, &end);
                return i < 3 && end != text && !*end && *value >= 0 && *value <= 1;
            },
            [](const clap_plugin_t *p, const clap_input_events_t *in, const clap_output_events_t *) {
                for (uint32_t i = 0; i < in->size(in); ++i) {
                    const auto *e = in->get(in, i);
                    if (e->space_id == CLAP_CORE_EVENT_SPACE_ID && e->type == CLAP_EVENT_PARAM_VALUE)
                        get(p).parameter(e);
                }
            }
        };
        if (!std::strcmp(id, CLAP_EXT_PARAMS)) return &params;
        if (!std::strcmp(id, CLAP_EXT_AUDIO_PORTS)) return &audio;
        if (!std::strcmp(id, CLAP_EXT_NOTE_PORTS)) return &notes;
        if (!std::strcmp(id, CLAP_EXT_RENDER)) return &mode;
        return nullptr;
    }

    clap_plugin_t plugin = {
        &descriptor, this,
        [](const clap_plugin_t *) { return true; },
        [](const clap_plugin_t *p) { delete &get(p); },
        [](const clap_plugin_t *p, double rate, uint32_t, uint32_t) {
            get(p).rate = rate;
            return get(p).offline && rate > 0;
        },
        [](const clap_plugin_t *p) { get(p).count = 0; },
        [](const clap_plugin_t *) { return true; },
        [](const clap_plugin_t *) {},
        [](const clap_plugin_t *p) { get(p).count = 0; },
        process, extension, [](const clap_plugin_t *) {}
    };
};

const char *const fxFeatures[] = {CLAP_PLUGIN_FEATURE_AUDIO_EFFECT, nullptr};
const clap_plugin_descriptor_t fxDescriptor = {
    CLAP_VERSION, "org.muse-daw.reference-delay-fx", "Muse Reference Delay FX", "muse-daw",
    "", "", "", "1.0", "Deterministic 128-sample latency test effect", fxFeatures
};

const clap_plugin_audio_ports_t fxAudio = {
    [](const clap_plugin_t *, bool input) -> uint32_t { return input ? 2 : 1; },
    [](const clap_plugin_t *, uint32_t index, bool input, clap_audio_port_info_t *info) {
        if (index > (input ? 1u : 0u)) return false;
        if (index) *info = {1, "Sidechain", 0, 2, CLAP_PORT_STEREO, CLAP_INVALID_ID};
        else *info = {0, "Stereo", CLAP_AUDIO_PORT_IS_MAIN, 2, CLAP_PORT_STEREO, CLAP_INVALID_ID};
        return true;
    }
};

struct DelayFx {
    static constexpr uint32_t latencySamples = 128;
    std::array<std::array<float, latencySamples>, 2> ring{};
    size_t pos = 0;
    double gain = 1.0, echo = 0, duck = 0;
    std::array<double, latencySamples> reduction{};
    std::array<std::array<float, 48001>, 2> history{};
    size_t cursor = 0;
    bool offline = false;

    static DelayFx &get(const clap_plugin_t *p) { return *static_cast<DelayFx *>(p->plugin_data); }

    void resetState() {
        for (auto &ch : ring) ch.fill(0);
        pos = cursor = 0;
        reduction.fill(0);
        for (auto &ch : history) ch.fill(0);
    }

    void parameter(const clap_event_header_t *e) {
        if (e->size < sizeof(clap_event_param_value_t)) return;
        const auto &param = *reinterpret_cast<const clap_event_param_value_t *>(e);
        if (param.param_id == 0) gain = param.value * 2.0;
        if (param.param_id == 1) echo = param.value;
        if (param.param_id == 2) duck = param.value;
    }

    static clap_process_status process(const clap_plugin_t *p, const clap_process_t *block) {
        auto &fx = get(p);
        if (!block->audio_inputs_count || !block->audio_outputs_count) return CLAP_PROCESS_ERROR;
        auto **in = block->audio_inputs[0].data32;
        auto **out = block->audio_outputs[0].data32;
        if (!in || !out) return CLAP_PROCESS_ERROR;
        const auto *events = block->in_events;
        const auto n = events ? events->size(events) : 0;
        uint32_t next = 0;
        for (uint32_t frame = 0; frame < block->frames_count; ++frame) {
            while (next < n) {
                const auto *e = events->get(events, next);
                if (e->time > frame) break;
                ++next;
                if (e->space_id == CLAP_CORE_EVENT_SPACE_ID && e->type == CLAP_EVENT_PARAM_VALUE) fx.parameter(e);
            }
            for (size_t c = 0; c < 2; ++c) {
                auto &line = fx.history[c];
                line[fx.cursor] = fx.ring[c][fx.pos];
                double y = line[fx.cursor];
                if (fx.echo > 0 && block->transport && block->transport->tempo >= 4) {
                    const auto lag = std::lround(48000 * 60 / (block->transport->tempo * 16));
                    y += fx.echo * 0.5 * line[(fx.cursor + line.size() - lag) % line.size()];
                }
                out[c][frame] = static_cast<float>(y * (1.0 - fx.reduction[fx.pos]));
                fx.ring[c][fx.pos] = static_cast<float>(in[c][frame] * fx.gain);
            }
            // Delay the detector by the same 128 frames as the main signal.
            fx.reduction[fx.pos] = 0;
            if (fx.duck > 0 && block->audio_inputs_count >= 2) {
                auto **key = block->audio_inputs[1].data32;
                const double peak = std::max(std::abs(key[0][frame]), std::abs(key[1][frame]));
                fx.reduction[fx.pos] = fx.duck * std::min(1.0, 2.0 * peak);
            }
            fx.cursor = (fx.cursor + 1) % fx.history[0].size();
            fx.pos = (fx.pos + 1) % latencySamples;
        }
        return CLAP_PROCESS_CONTINUE;
    }

    static const void *extension(const clap_plugin_t *, const char *id) {
        static const clap_plugin_render_t mode = {
            [](const clap_plugin_t *) { return false; },
            [](const clap_plugin_t *p, clap_plugin_render_mode m) {
                get(p).offline = m == CLAP_RENDER_OFFLINE;
                return get(p).offline;
            }
        };
        static const clap_plugin_latency_t latency = {
            [](const clap_plugin_t *) -> uint32_t { return latencySamples; }
        };
        static const clap_plugin_params_t params = {
            [](const clap_plugin_t *) -> uint32_t { return 3; },
            [](const clap_plugin_t *, uint32_t i, clap_param_info_t *info) {
                if (i > 2) return false;
                *info = {};
                info->id = i;
                info->flags = CLAP_PARAM_IS_AUTOMATABLE;
                info->min_value = 0;
                info->max_value = 1;
                info->default_value = i ? 0 : 0.5;
                std::strcpy(info->name, i == 2 ? "SidechainDuck" : i ? "TempoEcho" : "Gain");
                return true;
            },
            [](const clap_plugin_t *p, clap_id i, double *value) {
                if (i > 2) return false;
                *value = i == 2 ? get(p).duck : i ? get(p).echo : get(p).gain * 0.5;
                return true;
            },
            [](const clap_plugin_t *, clap_id i, double value, char *text, uint32_t size) {
                return i <= 2 && std::snprintf(text, size, "%.4f", value) < static_cast<int>(size);
            },
            [](const clap_plugin_t *, clap_id i, const char *text, double *value) {
                char *end;
                *value = std::strtod(text, &end);
                return i <= 2 && end != text && !*end && *value >= 0 && *value <= 1;
            },
            [](const clap_plugin_t *p, const clap_input_events_t *in, const clap_output_events_t *) {
                for (uint32_t i = 0; i < in->size(in); ++i) {
                    const auto *e = in->get(in, i);
                    if (e->space_id == CLAP_CORE_EVENT_SPACE_ID && e->type == CLAP_EVENT_PARAM_VALUE)
                        get(p).parameter(e);
                }
            }
        };
        if (!std::strcmp(id, CLAP_EXT_PARAMS)) return &params;
        if (!std::strcmp(id, CLAP_EXT_AUDIO_PORTS)) return &fxAudio;
        if (!std::strcmp(id, CLAP_EXT_LATENCY)) return &latency;
        if (!std::strcmp(id, CLAP_EXT_RENDER)) return &mode;
        return nullptr;
    }

    clap_plugin_t plugin = {
        &fxDescriptor, this,
        [](const clap_plugin_t *) { return true; },
        [](const clap_plugin_t *p) { delete &get(p); },
        [](const clap_plugin_t *p, double rate, uint32_t, uint32_t) {
            get(p).resetState();
            return get(p).offline && rate > 0;
        },
        [](const clap_plugin_t *p) { get(p).resetState(); },
        [](const clap_plugin_t *) { return true; },
        [](const clap_plugin_t *) {},
        [](const clap_plugin_t *p) { get(p).resetState(); },
        process, extension, [](const clap_plugin_t *) {}
    };
};

const clap_plugin_factory_t factory = {
    [](const clap_plugin_factory_t *) -> uint32_t { return 2; },
    [](const clap_plugin_factory_t *, uint32_t i) {
        return i == 0 ? &descriptor : i == 1 ? &fxDescriptor : nullptr;
    },
    [](const clap_plugin_factory_t *, const clap_host_t *host, const char *id) -> const clap_plugin_t * {
        if (!clap_version_is_compatible(host->clap_version)) return nullptr;
        if (!std::strcmp(id, descriptor.id)) {
            auto *s = new (std::nothrow) Sine;
            return s ? &s->plugin : nullptr;
        }
        if (!std::strcmp(id, fxDescriptor.id)) {
            auto *fx = new (std::nothrow) DelayFx;
            return fx ? &fx->plugin : nullptr;
        }
        return nullptr;
    }
};
} // namespace

extern "C" CLAP_EXPORT const clap_plugin_entry_t clap_entry = {
    CLAP_VERSION, [](const char *) { return true; }, [] {},
    [](const char *id) -> const void * { return std::strcmp(id, CLAP_PLUGIN_FACTORY_ID) ? nullptr : &factory; }
};
