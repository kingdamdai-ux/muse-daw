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

TrackPlan parseTrack(const Json &j, uint32_t frames, bool legacy) {
    TrackPlan plan{number(j.at("trackGainDb"), -120, 24), 0, true, {}, {}, {}};
    if (!legacy) {
        plan.pan = number(j.at("pan"), -1, 1);
        plan.inMix = j.at("inMix").get<bool>();
        if (j.contains("stemPath")) {
            plan.stemPath = textField(j.at("stemPath"));
            require(std::filesystem::u8path(plan.stemPath).is_absolute(), "Expected absolute stem path");
        }
    }
    require(j.at("events").is_array(), "Expected events array");
    std::unordered_map<int32_t, int16_t> active;
    for (const auto &item : j.at("events")) {
        clap_event_note_t e{};
        const auto frame = integer(item.at("frame"), frames);
        const bool on = item.at("type") == "on";
        require(on || item.at("type") == "off", "Unknown note event");
        if (!plan.events.empty()) {
            const auto &last = plan.events.back().header;
            require(frame > last.time || (frame == last.time && (on || last.type == CLAP_EVENT_NOTE_OFF)),
                    "Invalid event order");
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
        plan.events.push_back(e);
    }
    require(active.empty(), "Missing note off");
    return plan;
}

RenderPlan parsePlan(const Json &j) {
    const auto &version = j.at("version");
    require((version == 1 || version == 2 || version == 3) && j.at("sampleRate") == sampleRate && j.at("blockSize") == blockSize,
            "Unsupported CLAP render protocol");
    const auto frames = integer(j.at("frames"), 8 * 96000);
    require(frames && frames % 96000 == 0, "Expected 1 to 8 bars");
    RenderPlan plan{frames, number(j.at("masterGainDb"), -120, 12), {}};
    if (version == 1) {
        plan.tracks.push_back(parseTrack(j, frames, true));
    } else {
        require(j.contains("tracks"), "Invalid CLAP render protocol");
        const auto &tracks = j.at("tracks");
        require(tracks.is_array() && !tracks.empty() && tracks.size() <= 8, "Expected 1 to 8 tracks");
        for (const auto &track : tracks) plan.tracks.push_back(parseTrack(track, frames, false));
    }
    return plan;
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

File openPreset(const Json &spec, TrackPlan &track) {
    track.preset = textField(spec.at("path"));
    const auto fxp = std::filesystem::u8path(track.preset);
    require(fxp.is_absolute() && !_wcsicmp(fxp.extension().c_str(), L".fxp") && track.preset.size() < 256,
            "Invalid preset path");
    File file(CreateFileW(fxp.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                          FILE_ATTRIBUTE_NORMAL, nullptr));
    require(file.get() != INVALID_HANDLE_VALUE && sha256(file.get()) == spec.at("sha256"),
            "Preset file or hash mismatch");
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
        auto plan = parsePlan(request);
        const auto &plugin = request.at("plugin");
        const auto path = textField(plugin.at("path"));
        const auto dll = std::filesystem::u8path(path);
        const auto id = textField(plugin.at("pluginId"));
        const auto output = std::filesystem::u8path(textField(request.at("outputPath")));
        require(dll.is_absolute() && !_wcsicmp(dll.extension().c_str(), L".clap") && output.is_absolute(),
                "Expected absolute plugin and output paths");

        // Keep a read-only sharing handle from the hash check through DLL unload.
        File file(CreateFileW(dll.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                              FILE_ATTRIBUTE_NORMAL, nullptr));
        require(file.get() != INVALID_HANDLE_VALUE, "Cannot open CLAP file");
        require(plugin.at("sha256") == sha256(file.get()), "Plugin SHA-256 mismatch");
        std::vector<File> presets;
        if (argc == 2 && std::string(argv[1]) == "--probe-surge") {
            require(id == "org.surge-synth-team.surge-xt" && request.at("version") == 1, "Expected Surge XT probe");
            presets.push_back(openPreset(request.at("preset"), plan.tracks.front()));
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
