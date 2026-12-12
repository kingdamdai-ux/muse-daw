#pragma once

#include <clap/clap.h>
#include <stdexcept>
#include <string>
#include <vector>

constexpr uint32_t sampleRate = 48000;
constexpr uint32_t blockSize = 512;

inline void require(bool ok, const char *message) {
    if (!ok) throw std::runtime_error(message);
}

struct TrackPlan {
    double gainDb;
    double pan;
    bool inMix;
    std::string stemPath;
    // header.time is absolute until the event is delivered to process().
    std::vector<clap_event_note_t> events;
    std::string preset;
};

struct RenderPlan {
    uint32_t frames;
    double masterGainDb;
    std::vector<TrackPlan> tracks;
};

struct RenderedAudio {
    std::vector<uint8_t> master;
    std::vector<std::vector<uint8_t>> stems;
};

RenderedAudio render(const clap_plugin_entry_t &entry, const std::string &path,
                     const std::string &pluginId, const RenderPlan &plan);
