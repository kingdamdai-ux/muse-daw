#include "render.h"
#include <algorithm>
#include <nlohmann/json.hpp>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstring>
#include <future>
#include <iostream>
#include <memory>

namespace {
using Plugin = const clap_plugin_t *;
using Events = std::vector<Event>;

struct Host {
    std::atomic<bool> unsupported{false};
    std::atomic<bool> callback{false};
    static void rejectRequest(const clap_host_t *host) {
        static_cast<Host *>(host->host_data)->unsupported = true;
    }
    clap_host_t api = {
        CLAP_VERSION, this, "Muse Offline Host", "muse-daw",
        "https://github.com/kingdamdai-ux/muse-daw", "1.0",
        [](const clap_host_t *, const char *id) -> const void * {
            static const clap_host_latency_t latency{[](const clap_host_t *) {}};
            return !std::strcmp(id, CLAP_EXT_LATENCY) ? &latency : nullptr;
        },
        rejectRequest, [](const clap_host_t *) {}, [](const clap_host_t *host) {
            static_cast<Host *>(host->host_data)->callback = true;
        }
    };
};

struct Ports {
    uint32_t inputs, outputs;
};

Ports checkPorts(Plugin p, bool surge, bool midi) {
    const auto *audio = static_cast<const clap_plugin_audio_ports_t *>(p->get_extension(p, CLAP_EXT_AUDIO_PORTS));
    const auto *notes = static_cast<const clap_plugin_note_ports_t *>(p->get_extension(p, CLAP_EXT_NOTE_PORTS));
    clap_audio_port_info_t out{};
    clap_note_port_info_t in{};
    require(audio && notes, "Missing audio or note ports");
    Ports ports{audio->count(p, true), audio->count(p, false)};
    if (surge) std::cerr << "inputs=" << ports.inputs << " outputs=" << ports.outputs
                         << " notes=" << notes->count(p, true) << '\n';
    require(ports.inputs <= (surge ? 1u : 0u) && ports.outputs >= 1 && ports.outputs <= (surge ? 3u : 1u),
            "Unsupported audio port count");
    for (bool input : {true, false}) {
        for (uint32_t i = 0; i < (input ? ports.inputs : ports.outputs); ++i) {
            require(audio->get(p, i, input, &out) && out.channel_count == 2, "Expected stereo audio ports");
        }
    }
    require(notes && notes->count(p, true) == 1 && notes->get(p, 0, true, &in) &&
            (in.supported_dialects & CLAP_NOTE_DIALECT_CLAP), "Expected one CLAP note input");
    require(!midi || (in.supported_dialects & CLAP_NOTE_DIALECT_MIDI), "MIDI dialect unsupported");
    return ports;
}

Ports checkEffectPorts(Plugin p) {
    const auto *audio = static_cast<const clap_plugin_audio_ports_t *>(p->get_extension(p, CLAP_EXT_AUDIO_PORTS));
    clap_audio_port_info_t info{};
    require(audio, "Missing audio ports");
    Ports ports{audio->count(p, true), audio->count(p, false)};
    require(ports.inputs >= 1 && ports.inputs <= 2 && ports.outputs >= 1 && ports.outputs <= 3,
            "Unsupported FX audio port count");
    for (bool input : {true, false}) {
        for (uint32_t i = 0; i < (input ? ports.inputs : ports.outputs); ++i) {
            require(audio->get(p, i, input, &info) && info.channel_count == 2, "Expected stereo audio ports");
        }
    }
    return ports;
}

std::vector<uint8_t> wavBuffer(uint32_t frames) {
    const uint32_t bytes = frames * 6;
    std::vector<uint8_t> wav(44 + bytes);
    auto put = [&](size_t offset, uint32_t value, int width = 4) {
        for (int i = 0; i < width; ++i) wav[offset + i] = static_cast<uint8_t>(value >> (8 * i));
    };
    std::memcpy(wav.data(), "RIFF", 4);
    put(4, 36 + bytes);
    std::memcpy(wav.data() + 8, "WAVEfmt ", 8);
    put(16, 16);
    put(20, 1, 2);
    put(22, 2, 2);
    put(24, sampleRate);
    put(28, sampleRate * 6);
    put(32, 6, 2);
    put(34, 24, 2);
    std::memcpy(wav.data() + 36, "data", 4);
    put(40, bytes);
    return wav;
}

std::vector<float> process(Plugin plugin, const TrackPlan &plan, const RenderPlan &song, Ports ports,
                           uint32_t delayFrames) {
    const auto frames = song.frames;
    const uint32_t totalFrames = frames + delayFrames;
    std::vector<float> audio(frames * 2);
    Events events;
    clap_input_events_t input{
        &events,
        [](const clap_input_events_t *list) {
            return static_cast<uint32_t>(static_cast<Events *>(list->ctx)->size());
        },
        [](const clap_input_events_t *list, uint32_t index) {
            return &(*static_cast<const Events *>(list->ctx))[index].header();
        }
    };
    clap_output_events_t output{nullptr, [](const clap_output_events_t *, const clap_event_header_t *) {
        return true; // The offline export consumes only audio.
    }};
    std::array<std::array<float, blockSize>, 10> samples{};
    float *channels[10];
    for (size_t i = 0; i < samples.size(); ++i) channels[i] = samples[i].data();
    clap_audio_buffer_t buses[5]{};
    for (size_t i = 0; i < 5; ++i) buses[i] = {channels + 2 * i, nullptr, 2, 0, 0};
    clap_process_t block{};
    block.audio_outputs = buses;
    block.audio_outputs_count = ports.outputs;
    block.audio_inputs = ports.inputs ? &buses[3] : nullptr;
    block.audio_inputs_count = ports.inputs;
    block.in_events = &input;
    block.out_events = &output;
    clap_event_transport_t transport{};
    transport.header.size = sizeof(transport);
    transport.header.type = CLAP_EVENT_TRANSPORT;
    transport.flags = CLAP_TRANSPORT_HAS_TEMPO | CLAP_TRANSPORT_HAS_BEATS_TIMELINE |
                      CLAP_TRANSPORT_HAS_SECONDS_TIMELINE | CLAP_TRANSPORT_HAS_TIME_SIGNATURE |
                      CLAP_TRANSPORT_IS_PLAYING;
    transport.tempo = 120;
    transport.tsig_num = transport.tsig_denom = 4;
    if (!plan.preset.empty() || !song.tempo.empty() || plan.fx) block.transport = &transport;
    size_t segment = 0;

    require(plugin->start_processing(plugin), "Cannot start CLAP processing");
    std::unique_ptr<const clap_plugin_t, decltype(plugin->stop_processing)> stop(plugin, plugin->stop_processing);
    auto next = plan.events.begin();
    for (uint32_t start = 0; start < totalFrames || next != plan.events.end();) {
        // A note may end exactly at the song boundary. Process that off in
        // one extra frame without extending the exported PCM.
        const uint32_t remaining = start < totalFrames ? totalFrames - start : 0;
        uint32_t count = std::min(blockSize, remaining);
        if (plan.fx && !song.tempo.empty()) {
            while (segment + 1 < song.tempo.size() && song.tempo[segment + 1].frame <= start) ++segment;
            if (segment + 1 < song.tempo.size()) count = std::min(count, song.tempo[segment + 1].frame - start);
        }
        block.frames_count = count ? count : 1;
        block.steady_time = start;
        if (!song.tempo.empty()) {
            while (segment + 1 < song.tempo.size() && song.tempo[segment + 1].frame <= start) ++segment;
            const auto &s = song.tempo[segment];
            // Invert the timeline integral for BPM linear in quarter-note position.
            const double minutes = double(start - s.frame) / (60 * sampleRate);
            const double beats = s.slope ? s.bpm * std::expm1(s.slope * minutes) / s.slope : s.bpm * minutes;
            transport.tempo = s.bpm + beats * s.slope;
            require(std::isfinite(beats) && beats < 20000 && transport.tempo > 0 && transport.tempo < 1100,
                    "Invalid tempo ramp");
            transport.tempo_inc = transport.tempo * s.slope / (60 * sampleRate);
            transport.tsig_num = s.numerator;
            transport.tsig_denom = s.denominator;
            transport.bar_number = s.bar;
            transport.bar_start = std::llround(s.barStart * CLAP_BEATTIME_FACTOR);
            transport.song_pos_beats = std::llround((s.beat + beats) * CLAP_BEATTIME_FACTOR);
            transport.song_pos_seconds = int64_t(start) * CLAP_SECTIME_FACTOR / sampleRate;
        } else if (block.transport) {
            transport.song_pos_beats = int64_t(start) * CLAP_BEATTIME_FACTOR / (sampleRate / 2);
            transport.song_pos_seconds = int64_t(start) * CLAP_SECTIME_FACTOR / sampleRate;
            transport.bar_number = static_cast<int32_t>(start / (2 * sampleRate));
            transport.bar_start = int64_t(transport.bar_number) * 4 * CLAP_BEATTIME_FACTOR;
        }
        events.clear();
        while (next != plan.events.end() && next->header().time < start + block.frames_count) {
            events.push_back(*next++);
            events.back().header().time -= start;
        }
        for (auto &channel : samples) channel.fill(0);
        if (plan.fx && !plan.inputAudio.empty()) {
            for (uint32_t i = 0; i < count; ++i) {
                const uint32_t frame = start + i;
                if (frame >= frames) break;
                samples[6][i] = plan.inputAudio[2 * frame];
                samples[7][i] = plan.inputAudio[2 * frame + 1];
            }
        }
        if (plan.fx && ports.inputs >= 2 && !plan.sidechainAudio.empty()) {
            for (uint32_t i = 0; i < count; ++i) {
                const size_t offset = 2 * (start + i);
                if (offset + 1 >= plan.sidechainAudio.size()) break;
                samples[8][i] = plan.sidechainAudio[offset];
                samples[9][i] = plan.sidechainAudio[offset + 1];
            }
        }
        for (auto &bus : buses) bus.constant_mask = 0;
        require(plugin->process(plugin, &block) != CLAP_PROCESS_ERROR, "CLAP processing failed");
        for (uint32_t i = 0; i < count; ++i) {
            const uint32_t global = start + i;
            if (global < delayFrames || global - delayFrames >= frames) continue;
            for (size_t c = 0; c < 2; ++c) {
                require(std::isfinite(channels[c][i]), "Non-finite sample");
                audio[2 * (global - delayFrames) + c] = channels[c][i];
            }
        }
        start += count;
    }
    return audio;
}
// Presets may rename macros and invalidate cookies. Only IDs survive the load.
using MacroIds = std::array<clap_id, 8>;
MacroIds initialMacros(Plugin p, const clap_plugin_params_t *params) {
    MacroIds ids;
    ids.fill(CLAP_INVALID_ID);
    const auto count = params->count(p);
    for (uint32_t i = 0; i < count; ++i) {
        clap_param_info_t info{};
        if (!params->get_info(p, i, &info)) continue;
        for (size_t k = 0; k < ids.size(); ++k) {
            const auto n = std::to_string(k + 1);
            // Surge XT 1.3.4 exposes "M1: -" ... "M8: -" on the init patch.
            if (info.name == "Macro " + n || (std::string(info.module) == "/Macros/" &&
                std::string(info.name).rfind("M" + n + ":", 0) == 0)) {
                require(ids[k] == CLAP_INVALID_ID, "Ambiguous CLAP macro");
                ids[k] = info.id;
            }
        }
    }
    return ids;
}

auto macroBindings(Plugin p, const clap_plugin_params_t *params, const MacroIds &ids) {
    std::array<clap_param_info_t, 8> bindings{};
    const auto count = params->count(p);
    for (uint32_t i = 0; i < count; ++i) {
        clap_param_info_t info{};
        if (!params->get_info(p, i, &info) || info.id == CLAP_INVALID_ID) continue;
        const auto slot = std::find(ids.begin(), ids.end(), info.id);
        if (slot == ids.end()) continue;
        bindings[slot - ids.begin()] = info;
        std::cerr << "Macro " << (slot - ids.begin() + 1) << "=" << info.name << '\n';
    }
    return bindings;
}

void bindMacros(Plugin p, const clap_plugin_params_t *params, const MacroIds &ids, Events &events) {
    const auto bindings = macroBindings(p, params, ids);
    for (auto &event : events) {
        auto *e = std::get_if<clap_event_param_value_t>(&event.data);
        if (!e) continue;
        const auto &info = bindings.at(e->param_id);
        require(!(info.flags & CLAP_PARAM_IS_READONLY) && info.max_value > info.min_value &&
                std::isfinite(info.max_value - info.min_value), "Unresolved or read-only CLAP macro");
        e->param_id = info.id;
        e->cookie = info.cookie;
        e->value = info.min_value + e->value * (info.max_value - info.min_value);
    }
}

auto initialize(const clap_plugin_factory_t *factory, Host &host, const std::string &pluginId) {
    Plugin p = factory->create_plugin(factory, &host.api, pluginId.c_str());
    require(p, "Unknown CLAP plugin ID");
    std::unique_ptr<const clap_plugin_t, decltype(p->destroy)> destroy(p, p->destroy);
    require(p->desc && p->desc->id && pluginId == p->desc->id &&
            clap_version_is_compatible(p->desc->clap_version) && p->init(p), "Invalid CLAP plugin");
    return destroy;
}

void loadPreset(Plugin p, const std::string &preset) {
    if (!preset.empty()) {
        auto *loader = static_cast<const clap_plugin_preset_load_t *>(p->get_extension(p, CLAP_EXT_PRESET_LOAD));
        if (!loader) loader = static_cast<const clap_plugin_preset_load_t *>(p->get_extension(p, CLAP_EXT_PRESET_LOAD_COMPAT));
        std::cerr << "preset=" << bool(loader) << " state=" << bool(p->get_extension(p, CLAP_EXT_STATE))
                  << " render=" << bool(p->get_extension(p, CLAP_EXT_RENDER)) << '\n';
        require(loader && loader->from_location(p, CLAP_PRESET_DISCOVERY_LOCATION_FILE, preset.c_str(), nullptr),
                "Preset load failed");
    }
}

void bindFxParams(Plugin p, const clap_plugin_params_t *params, const std::vector<ParamSetting> &settings, Events &events) {
    if (settings.empty()) return;
    require(params, "FX parameters require CLAP_EXT_PARAMS");
    const auto count = params->count(p);
    std::vector<clap_param_info_t> writable;
    for (uint32_t i = 0; i < count; ++i) {
        clap_param_info_t info{};
        if (!params->get_info(p, i, &info) || info.id == CLAP_INVALID_ID ||
            (info.flags & CLAP_PARAM_IS_READONLY) || !(info.max_value > info.min_value) ||
            !std::isfinite(info.max_value - info.min_value)) continue;
        writable.push_back(info);
    }
    Events initEvents;
    for (const auto &setting : settings) {
        auto it = std::find_if(writable.begin(), writable.end(), [&](const clap_param_info_t &info) {
            std::string module = info.module;
            while (!module.empty() && module.front() == '/') module.erase(0, 1);
            while (!module.empty() && module.back() == '/') module.pop_back();
            return setting.name == info.name || (!module.empty() && setting.name == module + "/" + info.name) ||
                   (info.module[0] && setting.name == std::string(info.module) + "/" + info.name);
        });
        require(it != writable.end(), "Unknown CLAP FX parameter");
        double value = it->min_value + setting.value * (it->max_value - it->min_value);
        if (it->flags & CLAP_PARAM_IS_STEPPED) {
            value = std::clamp(std::round(value), it->min_value, it->max_value);
        }
        clap_event_param_value_t msg{};
        msg.header = {sizeof(msg), setting.frame, CLAP_CORE_EVENT_SPACE_ID, CLAP_EVENT_PARAM_VALUE, 0};
        msg.param_id = it->id;
        msg.cookie = it->cookie;
        msg.note_id = msg.port_index = msg.channel = msg.key = -1;
        msg.value = value;
        initEvents.push_back({msg});
    }
    events.insert(events.begin(), initEvents.begin(), initEvents.end());
    auto priority = [](const Event &e) {
        switch (e.header().type) {
            case CLAP_EVENT_NOTE_OFF: return 0;
            case CLAP_EVENT_NOTE_ON: return 2;
            case CLAP_EVENT_NOTE_EXPRESSION: return 3;
            default: return 1;
        }
    };
    std::stable_sort(events.begin(), events.end(), [&](const Event &a, const Event &b) {
        if (a.header().time != b.header().time) return a.header().time < b.header().time;
        return priority(a) < priority(b);
    });
}

std::vector<float> renderTrack(const clap_plugin_factory_t *factory, const std::string &pluginId,
                               TrackPlan track, const RenderPlan &song) {
    Host host;
    auto instance = initialize(factory, host, pluginId);
    Plugin p = instance.get();
    const bool macros = std::any_of(track.events.begin(), track.events.end(),
        [](const Event &e) { return e.header().type == CLAP_EVENT_PARAM_VALUE; });
    const auto *params = (macros || !track.paramSettings.empty())
        ? static_cast<const clap_plugin_params_t *>(p->get_extension(p, CLAP_EXT_PARAMS)) : nullptr;
    require(!macros || params, "Macro events require CLAP_EXT_PARAMS");
    const auto ids = macros && params ? initialMacros(p, params) : MacroIds{};
    const bool surge = pluginId == "org.surge-synth-team.surge-xt";
    loadPreset(p, track.preset);
    if (macros && params) bindMacros(p, params, ids, track.events);
    const auto ports = track.fx ? checkEffectPorts(p) : checkPorts(p, surge, std::any_of(track.events.begin(), track.events.end(),
        [](const Event &e) { return e.header().type == CLAP_EVENT_MIDI; }));
    const auto *mode = static_cast<const clap_plugin_render_t *>(p->get_extension(p, CLAP_EXT_RENDER));
    if (mode) require(!mode->has_hard_realtime_requirement(p) && mode->set(p, CLAP_RENDER_OFFLINE),
                      "Offline rendering unsupported");
    require(p->activate(p, sampleRate, 1, blockSize), "CLAP activation failed");
    std::unique_ptr<const clap_plugin_t, decltype(p->deactivate)> deactivate(p, p->deactivate);
    if (!track.paramSettings.empty()) bindFxParams(p, params, track.paramSettings, track.events);
    const auto *latency = static_cast<const clap_plugin_latency_t *>(p->get_extension(p, CLAP_EXT_LATENCY));
    const uint32_t delayFrames = latency ? latency->get(p) : 0;
    require(delayFrames <= sampleRate * 10, "Excessive CLAP plugin latency");
    auto worker = std::async(std::launch::async, process, p, std::cref(track), std::cref(song), ports, delayFrames);
    while (worker.wait_for(std::chrono::milliseconds(2)) != std::future_status::ready) {
        if (host.callback.exchange(false)) p->on_main_thread(p);
    }
    auto audio = worker.get();
    if (host.callback.exchange(false)) p->on_main_thread(p);
    if (surge) std::cerr << "latency=" << delayFrames << " restart=" << host.unsupported << '\n';
    require(!host.unsupported, "Unsupported CLAP host request");
    return audio;
}

void writeSample(std::vector<uint8_t> &wav, size_t index, double sample) {
    require(std::isfinite(sample), "Non-finite sample");
    const auto pcm = static_cast<uint32_t>(std::lround(
        std::clamp(sample * 8388608.0, -8388608.0, 8388607.0)));
    for (int byte = 0; byte < 3; ++byte) wav[44 + 3 * index + byte] = static_cast<uint8_t>(pcm >> (8 * byte));
}

// Unity center for the dual-mono reference instrument. Make hard pans exactly silent.
std::array<double, 2> panGains(double pan) {
    if (pan == 0) return {1, 1};
    const double angle = (pan + 1) * std::acos(-1.0) / 4;
    return {pan == 1 ? 0 : std::sqrt(2.0) * std::cos(angle),
            pan == -1 ? 0 : std::sqrt(2.0) * std::sin(angle)};
}
struct Factory {
    const clap_plugin_entry_t &entry;
    const clap_plugin_factory_t *factory;
    Factory(const clap_plugin_entry_t &api, const std::string &path) : entry(api) {
        require(clap_version_is_compatible(entry.clap_version) && entry.init(path.c_str()), "Cannot initialize CLAP");
        factory = static_cast<const clap_plugin_factory_t *>(entry.get_factory(CLAP_PLUGIN_FACTORY_ID));
        if (!factory) {
            entry.deinit();
            throw std::runtime_error("Missing CLAP factory");
        }
    }
    ~Factory() { entry.deinit(); }
};
} // namespace

nlohmann::json inspectPlugin(const clap_plugin_entry_t &entry, const std::string &path,
                             const std::string &id, const std::string &preset) {
    Factory session(entry, path);
    const auto *factory = session.factory;
    using Json = nlohmann::json;
    if (id.empty()) {
        Json plugins = Json::array();
        for (uint32_t i = 0; i < factory->get_plugin_count(factory); ++i) {
            const auto *desc = factory->get_plugin_descriptor(factory, i);
            require(desc && desc->id && desc->name, "Invalid CLAP descriptor");
            Json features = Json::array();
            if (desc->features) for (auto f = desc->features; *f; ++f) features.push_back(*f);
            plugins.push_back({{"id", desc->id}, {"name", desc->name},
                               {"vendor", desc->vendor ? desc->vendor : ""}, {"features", features}});
        }
        return {{"plugins", plugins}};
    }
    Host host;
    auto instance = initialize(factory, host, id);
    Plugin p = instance.get();
    const auto *params = static_cast<const clap_plugin_params_t *>(p->get_extension(p, CLAP_EXT_PARAMS));
    const auto ids = params ? initialMacros(p, params) : MacroIds{};
    loadPreset(p, preset);
    const auto *audio = static_cast<const clap_plugin_audio_ports_t *>(p->get_extension(p, CLAP_EXT_AUDIO_PORTS));
    const auto *notes = static_cast<const clap_plugin_note_ports_t *>(p->get_extension(p, CLAP_EXT_NOTE_PORTS));
    clap_audio_port_info_t out{};
    clap_audio_port_info_t inAudio{};
    clap_note_port_info_t in{};
    const bool stereo = audio && audio->count(p, false) && audio->get(p, 0, false, &out) && out.channel_count == 2;
    const bool stereoInput = audio && audio->count(p, true) && audio->get(p, 0, true, &inAudio) && inAudio.channel_count == 2;
    const auto dialects = notes && notes->count(p, true) && notes->get(p, 0, true, &in) ? in.supported_dialects : 0;
    bool compatible = true;
    try { checkPorts(p, id == "org.surge-synth-team.surge-xt", false); }
    catch (const std::runtime_error &) { compatible = false; }
    bool effectCompatible = true;
    try { checkEffectPorts(p); }
    catch (const std::runtime_error &) { effectCompatible = false; }
    uint32_t latencySamples = 0;
    if (compatible || effectCompatible) {
        const auto *mode = static_cast<const clap_plugin_render_t *>(p->get_extension(p, CLAP_EXT_RENDER));
        if (!mode || (!mode->has_hard_realtime_requirement(p) && mode->set(p, CLAP_RENDER_OFFLINE))) {
            if (p->activate(p, sampleRate, 1, blockSize)) {
                const auto *lat = static_cast<const clap_plugin_latency_t *>(p->get_extension(p, CLAP_EXT_LATENCY));
                if (lat) latencySamples = lat->get(p);
                p->deactivate(p);
            }
        }
    }
    Json writableParams = Json::array();
    if ((compatible || effectCompatible) && params) {
        for (uint32_t i = 0; i < params->count(p); ++i) {
            clap_param_info_t info{};
            if (!params->get_info(p, i, &info) || info.id == CLAP_INVALID_ID ||
                (info.flags & CLAP_PARAM_IS_READONLY) || !(info.max_value > info.min_value) ||
                !std::isfinite(info.max_value - info.min_value)) continue;
            double value = info.default_value;
            if (params->get_value && !params->get_value(p, info.id, &value)) value = info.default_value;
            const double normalized = std::clamp((value - info.min_value) / (info.max_value - info.min_value), 0., 1.);
            writableParams.push_back({
                {"name", info.name}, {"module", info.module},
                {"default", normalized}, {"stepped", bool(info.flags & CLAP_PARAM_IS_STEPPED)}
            });
        }
    }
    Json macros = Json::array();
    if (params) {
        const auto bindings = macroBindings(p, params, ids);
        for (size_t k = 0; k < ids.size(); ++k) {
            const auto &info = bindings[k];
            if ((info.flags & CLAP_PARAM_IS_READONLY) || !(info.max_value > info.min_value)) continue;
            std::string label = info.name;
            const auto n = std::to_string(k + 1);
            if (label.rfind("M" + n + ":", 0) == 0) label.erase(0, 3);
            label.erase(0, label.find_first_not_of(" \t"));
            label.erase(label.find_last_not_of(" \t") + 1);
            double value;
            if (!params->get_value || !params->get_value(p, info.id, &value)) value = info.default_value;
            double normalized = (value - info.min_value) / (info.max_value - info.min_value);
            require(std::isfinite(normalized), "Invalid CLAP macro range");
            macros.push_back({{"key", "macro" + n}, {"label", label}, {"default", std::clamp(normalized, 0., 1.)},
                              {"assigned", !label.empty() && label != "-"}});
        }
    }
    return {{"pluginId", id}, {"stereoOutput", stereo}, {"stereoInput", stereoInput},
            {"clapInput", bool(dialects & CLAP_NOTE_DIALECT_CLAP)},
            {"midiInput", bool(dialects & CLAP_NOTE_DIALECT_MIDI)}, {"compatible", compatible},
            {"effectCompatible", effectCompatible}, {"latencySamples", latencySamples},
            {"macros", macros}, {"params", writableParams}};
}

RenderedAudio render(const clap_plugin_entry_t &entry, const std::string &path,
                     const std::string &pluginId, const RenderPlan &plan) {
    Factory session(entry, path);
    const auto *factory = session.factory;

    // A fully muted mix creates no instances. Check the configured ID even then.
    bool found = false;
    const auto count = factory->get_plugin_count(factory);
    for (uint32_t i = 0; i < count; ++i) {
        const auto *desc = factory->get_plugin_descriptor(factory, i);
        if (desc && desc->id && pluginId == desc->id && clap_version_is_compatible(desc->clap_version)) {
            found = true;
            break;
        }
    }
    require(found, "Unknown CLAP plugin ID");

    RenderedAudio result;
    result.stems.resize(plan.tracks.size());
    std::vector<double> mix(plan.frames * 2);
    // Match the original single-track gain calculation down to the last PCM bit.
    const bool combined = plan.tracks.size() == 1 && plan.tracks[0].pan == 0;
    for (size_t index = 0; index < plan.tracks.size(); ++index) {
        const auto &track = plan.tracks[index];
        if (!track.inMix && track.stemPath.empty()) continue;
        const auto audio = renderTrack(factory, pluginId, track, plan);
        const auto pan = panGains(track.pan);
        const double gain = std::pow(10.0, track.gainDb / 20);
        const double mixGain = combined ? std::pow(10.0, (track.gainDb + plan.masterGainDb) / 20) : gain;
        auto &stem = result.stems[index];
        if (!track.stemPath.empty()) stem = wavBuffer(plan.frames);
        for (size_t i = 0; i < audio.size(); ++i) {
            const double sample = audio[i] * pan[i % 2];
            if (track.inMix) mix[i] += sample * mixGain;
            if (!stem.empty()) writeSample(stem, i, sample * gain);
        }
    }
    const double master = combined ? 1 : std::pow(10.0, plan.masterGainDb / 20);
    result.master = wavBuffer(plan.frames);
    for (size_t i = 0; i < mix.size(); ++i) writeSample(result.master, i, mix[i] * master);
    return result;
}
