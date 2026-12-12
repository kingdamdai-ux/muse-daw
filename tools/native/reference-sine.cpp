#include <clap/clap.h>
#include <array>
#include <cmath>
#include <cstring>
#include <new>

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
};

struct Sine {
    std::array<Voice, 256> voices{};
    size_t count = 0;
    double rate = 0;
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
                if (e->space_id != CLAP_CORE_EVENT_SPACE_ID ||
                    (e->type != CLAP_EVENT_NOTE_ON && e->type != CLAP_EVENT_NOTE_OFF &&
                     e->type != CLAP_EVENT_NOTE_CHOKE)) continue;
                if (e->size < sizeof(clap_event_note_t) ||
                    !s.event(*reinterpret_cast<const clap_event_note_t *>(e))) return CLAP_PROCESS_ERROR;
            }
            double sample = 0;
            for (size_t i = 0; i < s.count; ++i) {
                auto &v = s.voices[i];
                sample += v.level * std::cos(v.step * static_cast<double>(v.age++));
            }
            out[0][frame] = out[1][frame] = static_cast<float>(sample);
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

const clap_plugin_factory_t factory = {
    [](const clap_plugin_factory_t *) -> uint32_t { return 1; },
    [](const clap_plugin_factory_t *, uint32_t i) { return i == 0 ? &descriptor : nullptr; },
    [](const clap_plugin_factory_t *, const clap_host_t *host, const char *id) -> const clap_plugin_t * {
        if (!clap_version_is_compatible(host->clap_version) || std::strcmp(id, descriptor.id)) return nullptr;
        auto *s = new (std::nothrow) Sine;
        return s ? &s->plugin : nullptr;
    }
};
} // namespace

extern "C" CLAP_EXPORT const clap_plugin_entry_t clap_entry = {
    CLAP_VERSION, [](const char *) { return true; }, [] {},
    [](const char *id) -> const void * { return std::strcmp(id, CLAP_PLUGIN_FACTORY_ID) ? nullptr : &factory; }
};
