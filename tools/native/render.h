#pragma once

#include <clap/clap.h>
#include <nlohmann/json_fwd.hpp>
#include <stdexcept>
#include <string>
#include <vector>
#include <variant>

constexpr uint32_t sampleRate = 48000;
constexpr uint32_t blockSize = 512;

inline void require(bool ok, const char *message) {
    if (!ok) throw std::runtime_error(message);
}

struct Event {
    std::variant<clap_event_note_t, clap_event_note_expression_t, clap_event_midi_t, clap_event_param_value_t> data;
    clap_event_header_t &header() {
        return std::visit([](auto &event) -> auto & { return event.header; }, data);
    }
    const clap_event_header_t &header() const {
        return std::visit([](const auto &event) -> const auto & { return event.header; }, data);
    }
};

struct Tempo {
    uint32_t frame;
    double bpm, slope, beat, barStart;
    int32_t bar;
    uint16_t numerator, denominator;
};

struct ParamSetting {
    std::string name;
    double value;
    uint32_t frame = 0;
};

struct TrackPlan {
    double gainDb;
    double pan;
    bool inMix;
    std::string stemPath;
    // header.time is absolute until the event is delivered to process().
    std::vector<Event> events;
    std::string preset;
    bool fx = false;
    std::vector<float> inputAudio;
    std::vector<ParamSetting> paramSettings;
    std::vector<float> sidechainAudio{};
};

struct RenderPlan {
    uint32_t frames;
    double masterGainDb;
    std::vector<TrackPlan> tracks;
    std::vector<Tempo> tempo;
};

struct RenderedAudio {
    std::vector<uint8_t> master;
    std::vector<std::vector<uint8_t>> stems;
};

nlohmann::json inspectPlugin(const clap_plugin_entry_t &entry, const std::string &path,
                             const std::string &id, const std::string &preset);

RenderedAudio render(const clap_plugin_entry_t &entry, const std::string &path,
                     const std::string &pluginId, const RenderPlan &plan);
