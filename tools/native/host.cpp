#include "render.h"
#include <windows.h>
#include <bcrypt.h>
#include <nlohmann/json.hpp>
#include <array>
#include <cmath>
#include <cstring>
#include <filesystem>
#include <iostream>
#include <memory>
#include <type_traits>
#include <unordered_map>

namespace {
using Json = nlohmann::json;
struct CloseFile {
    void operator()(HANDLE h) const { if (h != INVALID_HANDLE_VALUE) CloseHandle(h); }
};
using File = std::unique_ptr<void, CloseFile>;

uint32_t integer(const Json &value, uint32_t limit) {
    require(value.is_number_unsigned() && value <= limit, "Invalid unsigned integer");
    return value.get<uint32_t>();
}

double number(const Json &value, double low, double high) {
    require(value.is_number() && value >= low && value <= high, "Number out of range");
    return value.get<double>();
}

std::string textField(const Json &value);

TrackPlan parseTrack(const Json &j, uint32_t frames, bool legacy, bool v4 = false, bool v5 = false, bool v9 = false) {
    TrackPlan plan{number(j.at("trackGainDb"), -120, 24), 0, true, {}, {}, {}, false, {}, {}};
    if (!legacy) {
        plan.pan = number(j.at("pan"), -1, 1);
        plan.inMix = j.at("inMix").get<bool>();
        if (j.contains("stemPath")) {
            plan.stemPath = textField(j.at("stemPath"));
            require(std::filesystem::u8path(plan.stemPath).is_absolute(), "Expected absolute stem path");
        }
    }
    if (v9 && j.contains("params")) {
        require(j.at("params").is_object(), "Expected synth params object");
        for (const auto &[key, val] : j.at("params").items())
            plan.paramSettings.push_back({key, number(val, 0, 1)});
    }
    if (v9 && j.contains("paramEvents")) {
        require(j.at("paramEvents").is_array(), "Expected synth parameter events");
        uint32_t previous = 0;
        for (const auto &event : j.at("paramEvents")) {
            const auto frame = integer(event.at("frame"), frames);
            require(frame >= previous, "Unordered synth events");
            plan.paramSettings.push_back({textField(event.at("name")), number(event.at("value"), 0, 1), frame});
            previous = frame;
        }
    }
    require(j.at("events").is_array(), "Expected events array");
    std::unordered_map<int32_t, int16_t> active;
    for (const auto &item : j.at("events")) {
        clap_event_note_t e{};
        const auto frame = integer(item.at("frame"), frames);
        const bool on = item.at("type") == "on";
        const bool cc = v4 && item.at("type") == "cc";
        const bool midi = cc || (v4 && item.at("type") == "pitch");
        const bool param = v5 && item.at("type") == "param";
        const bool expr = v9 && item.at("type") == "expr";
        require(expr || on || item.at("type") == "off" || midi || param, "Unknown note event");
        if (!plan.events.empty()) {
            const auto &last = plan.events.back().header();
            require(frame > last.time || (frame == last.time && (expr || (on && (!v9 || last.type != CLAP_EVENT_NOTE_EXPRESSION)) || last.type == CLAP_EVENT_NOTE_OFF ||
                    ((midi || param) && (last.type == CLAP_EVENT_MIDI || last.type == CLAP_EVENT_PARAM_VALUE)))),
                    "Invalid event order");
        }
        if (expr) {
            clap_event_note_expression_t msg{};
            msg.header = {sizeof(msg), frame, CLAP_CORE_EVENT_SPACE_ID, CLAP_EVENT_NOTE_EXPRESSION, 0};
            msg.note_id = static_cast<int32_t>(integer(item.at("noteId"), INT32_MAX));
            msg.key = static_cast<int16_t>(integer(item.at("key"), 127));
            const auto it = active.find(msg.note_id);
            require(it != active.end() && it->second == msg.key, "Inactive expression note");
            const auto name = textField(item.at("expression"));
            if (name == "tuning") msg.expression_id = CLAP_NOTE_EXPRESSION_TUNING;
            else if (name == "pan") msg.expression_id = CLAP_NOTE_EXPRESSION_PAN;
            else if (name == "brightness") msg.expression_id = CLAP_NOTE_EXPRESSION_BRIGHTNESS;
            else if (name == "pressure") msg.expression_id = CLAP_NOTE_EXPRESSION_PRESSURE;
            else throw std::runtime_error("Unknown note expression");
            msg.value = name == "tuning" ? number(item.at("value"), -24, 24) : number(item.at("value"), 0, 1);
            plan.events.push_back({msg});
            continue;
        }
        if (param) {
            const auto key = textField(item.at("key"));
            require(key.size() == 6 && key.compare(0, 5, "macro") == 0 && key[5] >= '1' && key[5] <= '8',
                    "Expected macro1 through macro8");
            clap_event_param_value_t msg{};
            msg.header = {sizeof(msg), frame, CLAP_CORE_EVENT_SPACE_ID, CLAP_EVENT_PARAM_VALUE, 0};
            msg.param_id = key[5] - '1'; // Local slot until the instance has loaded its preset.
            msg.note_id = msg.port_index = msg.channel = msg.key = -1;
            msg.value = number(item.at("value"), 0, 1);
            plan.events.push_back({msg});
            continue;
        }
        if (midi) {
            clap_event_midi_t msg{};
            msg.header = {sizeof(msg), frame, CLAP_CORE_EVENT_SPACE_ID, CLAP_EVENT_MIDI, 0};
            const auto value = integer(item.at("value"), cc ? 127 : 16383);
            msg.data[0] = cc ? 0xb0 : 0xe0;
            msg.data[1] = static_cast<uint8_t>(cc ? integer(item.at("controller"), 127) : value & 127);
            msg.data[2] = static_cast<uint8_t>(cc ? value : value >> 7);
            plan.events.push_back({msg});
            continue;
        }
        e.header.size = sizeof(e);
        e.header.time = frame;
        e.header.space_id = CLAP_CORE_EVENT_SPACE_ID;
        e.header.type = on ? CLAP_EVENT_NOTE_ON : CLAP_EVENT_NOTE_OFF;
        e.note_id = static_cast<int32_t>(integer(item.at("noteId"), INT32_MAX));
        e.key = static_cast<int16_t>(integer(item.at("key"), 127));
        e.velocity = number(item.at("velocity"), 0, 1);
        if (on) {
            require(frame < frames && active.emplace(e.note_id, e.key).second, "Invalid note on");
        } else {
            auto it = active.find(e.note_id);
            require(it != active.end() && it->second == e.key, "Unmatched note off");
            active.erase(it);
        }
        plan.events.push_back({e});
        if (item.contains("semitones")) {
            require(v5 && on, "Tuning requires v5 note on");
            clap_event_note_expression_t tuning{};
            tuning.header = {sizeof(tuning), frame, CLAP_CORE_EVENT_SPACE_ID, CLAP_EVENT_NOTE_EXPRESSION, 0};
            tuning.note_id = e.note_id;
            tuning.key = e.key;
            tuning.expression_id = CLAP_NOTE_EXPRESSION_TUNING;
            tuning.value = number(item.at("semitones"), -12, 12);
            plan.events.push_back({tuning});
        }
    }
    require(active.empty(), "Missing note off");
    return plan;
}

std::vector<float> readWavStereo48k(const std::filesystem::path &path) {
    File file(CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                          FILE_ATTRIBUTE_NORMAL, nullptr));
    require(file.get() != INVALID_HANDLE_VALUE, "Cannot open FX input WAV");
    LARGE_INTEGER size{};
    require(GetFileSizeEx(file.get(), &size) && size.QuadPart >= 44 && size.QuadPart <= 256LL * 1024 * 1024,
            "Invalid FX input WAV size");
    std::vector<uint8_t> bytes(static_cast<size_t>(size.QuadPart));
    DWORD readTotal = 0;
    while (readTotal < bytes.size()) {
        DWORD chunk = 0;
        require(ReadFile(file.get(), bytes.data() + readTotal,
                         static_cast<DWORD>(bytes.size() - readTotal), &chunk, nullptr) && chunk > 0,
                "Failed reading FX input WAV");
        readTotal += chunk;
    }
    auto u16 = [&](size_t off) -> uint16_t { return uint16_t(bytes[off]) | (uint16_t(bytes[off + 1]) << 8); };
    auto u32 = [&](size_t off) -> uint32_t {
        return uint32_t(bytes[off]) | (uint32_t(bytes[off + 1]) << 8) |
               (uint32_t(bytes[off + 2]) << 16) | (uint32_t(bytes[off + 3]) << 24);
    };
    require(!memcmp(bytes.data(), "RIFF", 4) && !memcmp(bytes.data() + 8, "WAVE", 4), "Invalid WAV container");
    const size_t riffEnd = std::min(bytes.size(), size_t(u32(4)) + 8);
    uint16_t codec = 0, channels = 0, stride = 0, bits = 0;
    uint32_t sr = 0;
    size_t dataStart = 0, dataSize = 0;
    for (size_t pos = 12; pos + 8 <= riffEnd;) {
        const uint32_t chunkSize = u32(pos + 4);
        const size_t body = pos + 8;
        require(body + chunkSize <= riffEnd, "Corrupt WAV chunk");
        if (!memcmp(bytes.data() + pos, "fmt ", 4)) {
            require(chunkSize >= 16, "Invalid WAV fmt chunk");
            codec = u16(body);
            if (codec == 65534 && chunkSize >= 40) codec = u16(body + 24);
            channels = u16(body + 2);
            sr = u32(body + 4);
            stride = u16(body + 12);
            bits = u16(body + 14);
        } else if (!memcmp(bytes.data() + pos, "data", 4)) {
            dataStart = body;
            dataSize = chunkSize;
        }
        pos = body + chunkSize + (chunkSize & 1u);
    }
    require(dataStart && dataSize && channels == 2 && sr == sampleRate &&
            ((codec == 1 && (bits == 16 || bits == 24)) || (codec == 3 && bits == 32)) &&
            stride == channels * bits / 8 && dataSize % stride == 0,
            "Expected stereo 48 kHz 16/24-bit PCM or 32-bit float WAV");
    const size_t frames = dataSize / stride;
    require(frames > 0 && frames <= sampleRate * 600, "Invalid FX WAV duration");
    std::vector<float> audio(frames * 2);
    const size_t bps = bits / 8;
    for (size_t i = 0; i < frames * 2; ++i) {
        const size_t off = dataStart + i * bps;
        if (codec == 3) {
            float sample;
            memcpy(&sample, bytes.data() + off, 4);
            require(std::isfinite(sample), "Non-finite FX input sample");
            audio[i] = sample;
        } else if (bits == 16) {
            const int16_t pcm = static_cast<int16_t>(u16(off));
            audio[i] = pcm / 32768.0f;
        } else {
            int32_t pcm = int32_t(bytes[off]) | (int32_t(bytes[off + 1]) << 8) | (int32_t(bytes[off + 2]) << 16);
            if (pcm & 0x800000) pcm |= ~0xffffff;
            audio[i] = static_cast<float>(pcm / 8388608.0);
        }
    }
    return audio;
}

void parseTempo(const Json &, RenderPlan &);

RenderPlan parsePlan(const Json &j) {
    const auto &version = j.at("version");
    if (version == 6 || version == 7 || version == 8) {
        require(j.at("sampleRate") == sampleRate && j.at("blockSize") == blockSize,
                "Unsupported CLAP FX protocol");
        const auto inputPath = textField(j.at("inputPath"));
        const auto wavPath = std::filesystem::u8path(inputPath);
        require(wavPath.is_absolute() && !_wcsicmp(wavPath.extension().c_str(), L".wav"),
                "Expected absolute FX input WAV path");
        auto inputAudio = readWavStereo48k(wavPath);
        const uint32_t frames = static_cast<uint32_t>(inputAudio.size() / 2);
        if (j.contains("frames")) {
            require(integer(j.at("frames"), sampleRate * 600) == frames, "FX frame mismatch");
        }
        TrackPlan track{0.0, 0.0, true, {}, {}, {}, true, std::move(inputAudio), {}};
        if (version == 8 && j.contains("sidechainPath")) {
            const auto key = std::filesystem::u8path(textField(j.at("sidechainPath")));
            require(key.is_absolute() && !_wcsicmp(key.extension().c_str(), L".wav"),
                    "Expected absolute FX sidechain WAV path");
            track.sidechainAudio = readWavStereo48k(key);
        }
        if (j.contains("params")) {
            const auto &params = j.at("params");
            require(params.is_object(), "Expected FX params object");
            for (const auto &[key, val] : params.items()) {
                track.paramSettings.push_back({key, number(val, 0, 1)});
            }
        }
        if (version >= 7 && j.contains("paramEvents")) {
            require(j.at("paramEvents").is_array(), "Expected paramEvents array");
            uint32_t previous = 0;
            for (const auto &event : j.at("paramEvents")) {
                const auto frame = integer(event.at("frame"), frames);
                require(frame >= previous, "Unordered FX events");
                track.paramSettings.push_back({textField(event.at("name")), number(event.at("value"), 0, 1), frame});
                previous = frame;
            }
        }
        RenderPlan plan{frames, 0.0, {std::move(track)}, {}};
        if (version >= 7 && j.contains("tempoSegments")) parseTempo(j, plan);
        return plan;
    }
    const bool v9 = version == 9;
    const bool v5 = version == 5 || v9;
    const bool v4 = version == 4 || v5;
    require((version == 1 || version == 2 || version == 3 || v4) && j.at("sampleRate") == sampleRate && j.at("blockSize") == blockSize,
            "Unsupported CLAP render protocol");
    const auto frames = integer(j.at("frames"), v4 ? sampleRate * 600 : 8 * 96000);
    require(frames && (v4 || frames % 96000 == 0), v4 ? "Expected positive frames" : "Expected 1 to 8 bars");
    RenderPlan plan{frames, number(j.at("masterGainDb"), -120, 12), {}, {}};
    if (version == 1) {
        plan.tracks.push_back(parseTrack(j, frames, true));
    } else {
        require(j.contains("tracks"), "Invalid CLAP render protocol");
        const auto &tracks = j.at("tracks");
        require(tracks.is_array() && !tracks.empty() && tracks.size() <= (v5 ? 32u : 8u),
                v5 ? "Expected 1 to 32 tracks" : "Expected 1 to 8 tracks");
        for (const auto &track : tracks) plan.tracks.push_back(parseTrack(track, frames, false, v4, v5, v9));
    }
    if (v4) parseTempo(j, plan);
    return plan;
}

void parseTempo(const Json &j, RenderPlan &plan) {
    const auto frames = plan.frames;
    const auto &segments = j.at("tempoSegments");
    require(segments.is_array() && !segments.empty(), "Expected tempo segments");
    for (const auto &s : segments) {
        const auto frame = integer(s.at("frame"), frames);
        const auto num = integer(s.at("numerator"), 32), den = integer(s.at("denominator"), 32);
        require((plan.tempo.empty() ? frame == 0 : frame > plan.tempo.back().frame) &&
                num && den && !(den & (den - 1)), "Invalid tempo segment");
        plan.tempo.push_back({frame, number(s.at("bpm"), 4, 1000), number(s.at("slope"), -1e6, 1e6),
            number(s.at("beatPos"), 0, 16384), number(s.at("barStartBeat"), 0, 16384),
            static_cast<int32_t>(integer(s.at("barNumber"), 128)),
            static_cast<uint16_t>(num), static_cast<uint16_t>(den)});
    }
}

std::string sha256(HANDLE file) {
    BCRYPT_ALG_HANDLE algorithm{};
    require(BCryptOpenAlgorithmProvider(&algorithm, BCRYPT_SHA256_ALGORITHM, nullptr, 0) >= 0, "No SHA-256");
    const auto close = [](void *handle) { BCryptCloseAlgorithmProvider(handle, 0); };
    std::unique_ptr<void, decltype(close)> provider(algorithm, close);
    BCRYPT_HASH_HANDLE hash{};
    require(BCryptCreateHash(algorithm, &hash, nullptr, 0, nullptr, 0, 0) >= 0, "Cannot start SHA-256");
    std::unique_ptr<void, decltype(&BCryptDestroyHash)> cleanup(hash, BCryptDestroyHash);
    std::array<unsigned char, 65536> buffer;
    DWORD count;
    for (;;) {
        require(ReadFile(file, buffer.data(), static_cast<DWORD>(buffer.size()), &count, nullptr), "Plugin read failed");
        if (!count) break;
        require(BCryptHashData(hash, buffer.data(), count, 0) >= 0, "Plugin hashing failed");
    }
    unsigned char digest[32];
    require(BCryptFinishHash(hash, digest, sizeof(digest), 0) >= 0, "Cannot finish SHA-256");
    const char *digits = "0123456789abcdef";
    std::string hex;
    for (auto byte : digest) {
        hex += digits[byte >> 4];
        hex += digits[byte & 15];
    }
    return hex;
}

std::string textField(const Json &value) {
    auto text = value.get<std::string>();
    require(!text.empty() && text.find('\0') == std::string::npos, "Invalid text field");
    return text;
}

File openPreset(const Json &spec, TrackPlan &track, bool surge = true, bool inspect = false) {
    track.preset = textField(spec.at("path"));
    const auto fxp = std::filesystem::u8path(track.preset);
    require(fxp.is_absolute() && !_wcsicmp(fxp.extension().c_str(), L".fxp") && track.preset.size() < 256,
            "Invalid preset path");
    File file(CreateFileW(fxp.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                          FILE_ATTRIBUTE_NORMAL, nullptr));
    require(file.get() != INVALID_HANDLE_VALUE && (inspect || sha256(file.get()) == spec.at("sha256")),
            "Preset file or hash mismatch");
    if (!surge) return file;
    // The loader may acknowledge a queued file before reading it. Reject broken
    // Surge FXP envelopes before invoking the plugin.
    LARGE_INTEGER size{}, start{};
    std::array<unsigned char, 64> bytes{};
    DWORD count = 0;
    require(GetFileSizeEx(file.get(), &size) && SetFilePointerEx(file.get(), start, nullptr, FILE_BEGIN) &&
            ReadFile(file.get(), bytes.data(), 64, &count, nullptr) && count == 64, "Invalid preset file");
    const auto length = (uint32_t(bytes[56]) << 24) | (uint32_t(bytes[57]) << 16) |
                        (uint32_t(bytes[58]) << 8) | bytes[59];
    require(size.QuadPart == 60LL + length && length > 4 && !memcmp(bytes.data(), "CcnK", 4) &&
            !memcmp(bytes.data() + 8, "FPCh", 4) && !memcmp(bytes.data() + 16, "cjs3", 4) &&
            !memcmp(bytes.data() + 60, "sub3", 4), "Invalid Surge preset");
    return file;
}

void save(const std::filesystem::path &path, const std::vector<uint8_t> &data) {
    File out(CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));
    require(out.get() != INVALID_HANDLE_VALUE, "Cannot create temporary WAV");
    DWORD written;
    require(WriteFile(out.get(), data.data(), static_cast<DWORD>(data.size()), &written, nullptr) &&
            written == data.size(), "WAV write failed");
}
} // namespace

int main(int argc, char **argv) {
    SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);
    try {
        const auto request = Json::parse(std::cin);
        const bool inspect = argc == 2 && std::string(argv[1]) == "--inspect-plugin";
        auto plan = inspect ? RenderPlan{} : parsePlan(request);
        const auto &plugin = inspect ? request : request.at("plugin");
        const auto path = textField(plugin.at(inspect ? "pluginPath" : "path"));
        const auto dll = std::filesystem::u8path(path);
        const auto id = inspect && !plugin.contains("pluginId") ? std::string{} : textField(plugin.at("pluginId"));
        std::filesystem::path output;
        if (!inspect) output = std::filesystem::u8path(textField(request.at("outputPath")));
        require(dll.is_absolute() && !_wcsicmp(dll.extension().c_str(), L".clap") && (inspect || output.is_absolute()),
                "Expected absolute plugin and output paths");

        // Keep a read-only sharing handle from the hash check through DLL unload.
        File file(CreateFileW(dll.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                              FILE_ATTRIBUTE_NORMAL, nullptr));
        require(file.get() != INVALID_HANDLE_VALUE, "Cannot open CLAP file");
        require(inspect || plugin.at("sha256") == sha256(file.get()), "Plugin SHA-256 mismatch");
        std::vector<File> presets;
        TrackPlan probe{};
        if (inspect) {
            if (request.contains("presetPath")) {
                require(!id.empty(), "Preset needs a plugin ID");
                presets.push_back(openPreset(Json{{"path", request.at("presetPath")}}, probe,
                                             id == "org.surge-synth-team.surge-xt", true));
            }
        } else if (argc == 2 && std::string(argv[1]) == "--probe-surge") {
            require(id == "org.surge-synth-team.surge-xt" && request.at("version") == 1, "Expected Surge XT probe");
            presets.push_back(openPreset(request.at("preset"), plan.tracks.front()));
        } else if (request.at("version") == 6 || request.at("version") == 7 || request.at("version") == 8) {
            if (request.contains("preset")) presets.push_back(openPreset(request.at("preset"), plan.tracks.front(), false));
        } else if (request.at("version") == 4 || request.at("version") == 5 || request.at("version") == 9) {
            for (size_t i = 0; i < plan.tracks.size(); ++i) {
                const auto &track = request.at("tracks").at(i);
                if (!track.contains("preset")) continue;
                presets.push_back(openPreset(track.at("preset"), plan.tracks[i], id == "org.surge-synth-team.surge-xt"));
            }
        } else if (request.at("version") == 3) {
            require(id == "org.surge-synth-team.surge-xt", "Expected Surge XT for protocol v3");
            for (size_t i = 0; i < plan.tracks.size(); ++i) {
                presets.push_back(openPreset(request.at("tracks").at(i).at("preset"), plan.tracks[i]));
            }
        } else {
            require(id != "org.surge-synth-team.surge-xt", "Surge XT requires protocol v3");
        }
        const auto module = LoadLibraryExW(dll.c_str(), nullptr,
                                           LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
        require(module, "Cannot load CLAP file");
        std::unique_ptr<std::remove_pointer_t<HMODULE>, decltype(&FreeLibrary)> unload(module, FreeLibrary);
        const auto *entry = reinterpret_cast<const clap_plugin_entry_t *>(GetProcAddress(module, "clap_entry"));
        require(entry, "Missing clap_entry");
        if (inspect) {
            std::cout << inspectPlugin(*entry, path, id, probe.preset).dump() << '\n';
            return 0;
        }
        const auto audio = render(*entry, path, id, plan);
        for (size_t i = 0; i < plan.tracks.size(); ++i) {
            if (!audio.stems[i].empty()) save(std::filesystem::u8path(plan.tracks[i].stemPath), audio.stems[i]);
        }
        save(output, audio.master);
        std::cout << Json{{"version", request.at("version")}, {"pluginId", id}, {"frames", plan.frames}}.dump() << '\n';
        return 0;
    } catch (const std::exception &error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
