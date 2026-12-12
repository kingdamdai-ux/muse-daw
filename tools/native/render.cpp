#include "render.h"
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstring>
#include <future>
#include <memory>

namespace {
using Plugin = const clap_plugin_t *;
using Events = std::vector<clap_event_note_t>;

struct Host {
    // This offline host always processes every block. It cannot handle restarts
    // or main-thread callbacks from a plug-in during a render.
    std::atomic<bool> unsupported{false};
    static void rejectRequest(const clap_host_t *host) {
        static_cast<Host *>(host->host_data)->unsupported = true;
    }
    clap_host_t api = {
        CLAP_VERSION, this, "Muse Offline Host", "muse-daw",
        "https://github.com/kingdamdai-ux/muse-daw", "1.0",
        [](const clap_host_t *, const char *) -> const void * { return nullptr; },
        rejectRequest, [](const clap_host_t *) {}, rejectRequest
    };
};

void checkPorts(Plugin p) {
    const auto *audio = static_cast<const clap_plugin_audio_ports_t *>(p->get_extension(p, CLAP_EXT_AUDIO_PORTS));
    const auto *notes = static_cast<const clap_plugin_note_ports_t *>(p->get_extension(p, CLAP_EXT_NOTE_PORTS));
    clap_audio_port_info_t out{};
    clap_note_port_info_t in{};
    require(audio && audio->count(p, true) == 0 && audio->count(p, false) == 1 &&
            audio->get(p, 0, false, &out) && out.channel_count == 2, "Expected one stereo output and no audio inputs");
    require(notes && notes->count(p, true) == 1 && notes->get(p, 0, true, &in) &&
            (in.supported_dialects & CLAP_NOTE_DIALECT_CLAP), "Expected one CLAP note input");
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

std::vector<float> process(Plugin plugin, const TrackPlan &plan, uint32_t frames) {
    std::vector<float> audio(frames * 2);
    Events events;
    clap_input_events_t input{
        &events,
        [](const clap_input_events_t *list) {
            return static_cast<uint32_t>(static_cast<Events *>(list->ctx)->size());
        },
        [](const clap_input_events_t *list, uint32_t index) {
            return &(*static_cast<const Events *>(list->ctx))[index].header;
        }
    };
    clap_output_events_t output{nullptr, [](const clap_output_events_t *, const clap_event_header_t *) {
        return true; // The offline export consumes only audio.
    }};
    std::array<float, blockSize> left{}, right{};
    float *channels[] = {left.data(), right.data()};
    clap_audio_buffer_t bus{channels, nullptr, 2, 0, 0};
    clap_process_t block{};
    block.audio_outputs = &bus;
    block.audio_outputs_count = 1;
    block.in_events = &input;
    block.out_events = &output;

    require(plugin->start_processing(plugin), "Cannot start CLAP processing");
    std::unique_ptr<const clap_plugin_t, decltype(plugin->stop_processing)> stop(plugin, plugin->stop_processing);
    auto next = plan.events.begin();
    for (uint32_t start = 0; start < frames || next != plan.events.end();) {
        // A note may end exactly at the song boundary. Process that off in
        // one extra frame without extending the exported PCM.
        const uint32_t count = std::min(blockSize, frames - start);
        block.frames_count = count ? count : 1;
        block.steady_time = start;
        events.clear();
        while (next != plan.events.end() && next->header.time < start + block.frames_count) {
            events.push_back(*next++);
            events.back().header.time -= start;
        }
        left.fill(0);
        right.fill(0);
        bus.constant_mask = 0;
        require(plugin->process(plugin, &block) != CLAP_PROCESS_ERROR, "CLAP processing failed");
        for (uint32_t i = 0; i < count; ++i) {
            for (size_t c = 0; c < 2; ++c) {
                require(std::isfinite(channels[c][i]), "Non-finite sample");
                audio[2 * (start + i) + c] = channels[c][i];
            }
        }
        start += count;
    }
    return audio;
}
std::vector<float> renderTrack(const clap_plugin_factory_t *factory, const std::string &pluginId,
                               const TrackPlan &track, uint32_t frames) {
    Host host;
    Plugin p = factory->create_plugin(factory, &host.api, pluginId.c_str());
    require(p, "Unknown CLAP plugin ID");
    std::unique_ptr<const clap_plugin_t, decltype(p->destroy)> destroy(p, p->destroy);
    require(p->desc && p->desc->id && pluginId == p->desc->id &&
            clap_version_is_compatible(p->desc->clap_version) && p->init(p), "Invalid CLAP plugin");
    checkPorts(p);
    const auto *mode = static_cast<const clap_plugin_render_t *>(p->get_extension(p, CLAP_EXT_RENDER));
    if (mode) require(!mode->has_hard_realtime_requirement(p) && mode->set(p, CLAP_RENDER_OFFLINE),
                      "Offline rendering unsupported");
    require(p->activate(p, sampleRate, 1, blockSize), "CLAP activation failed");
    std::unique_ptr<const clap_plugin_t, decltype(p->deactivate)> deactivate(p, p->deactivate);
    const auto *latency = static_cast<const clap_plugin_latency_t *>(p->get_extension(p, CLAP_EXT_LATENCY));
    require(!latency || latency->get(p) == 0, "Plugin latency unsupported");
    auto audio = std::async(std::launch::async, process, p, std::cref(track), frames).get();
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
} // namespace

RenderedAudio render(const clap_plugin_entry_t &entry, const std::string &path,
                     const std::string &pluginId, const RenderPlan &plan) {
    require(clap_version_is_compatible(entry.clap_version) && entry.init(path.c_str()), "Cannot initialize CLAP");
    struct EntryGuard {
        const clap_plugin_entry_t &entry;
        ~EntryGuard() { entry.deinit(); }
    } guard{entry};
    const auto *factory = static_cast<const clap_plugin_factory_t *>(entry.get_factory(CLAP_PLUGIN_FACTORY_ID));
    require(factory, "Missing CLAP factory");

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
        const auto audio = renderTrack(factory, pluginId, track, plan.frames);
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
