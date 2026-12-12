// Capability-bounded CPython/WASI launcher. The host supervisor
// supplies absolute, checksum-verified immutable module and stdlib paths.
// Wasmtime's C ABI uses anonymous structs/unions; scope MSVC C4201 to
// upstream headers while keeping /W4 /WX for all broker code.
#ifdef _MSC_VER
#pragma warning(push)
#pragma warning(disable : 4201)
#endif
#include <wasmtime.h>
#ifdef _MSC_VER
#pragma warning(pop)
#endif
#include <wasi.h>

#include <array>
#include <cstddef>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <memory>
#include <system_error>
#include <vector>
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <fcntl.h>
#include <io.h>
#endif

namespace fs = std::filesystem;
namespace {
constexpr size_t kModule = 64 * 1024 * 1024;
constexpr uint64_t kFuel = 1600000000;

template <typename T, void (*Free)(T*)>
using Owned = std::unique_ptr<T, decltype(Free)>;

Owned<wasm_engine_t, wasm_engine_delete> make_engine(bool portable_target) {
    auto* config = wasm_config_new();
    if (!config) return {nullptr, wasm_engine_delete};
    wasmtime_config_consume_fuel_set(config, true);
#ifdef WASMTIME_FEATURE_PARALLEL_COMPILATION
    wasmtime_config_parallel_compilation_set(config, false);
#endif
#ifdef _WIN32
    if (portable_target) {
        Owned<wasmtime_error_t, wasmtime_error_delete> target(
            wasmtime_config_target_set(config, "x86_64-pc-windows-msvc"), wasmtime_error_delete);
        if (target) {
            wasm_config_delete(config);
            return {nullptr, wasm_engine_delete};
        }
    }
#else
    (void)portable_target;
#endif
    return {wasm_engine_new_with_config(config), wasm_engine_delete};
}

#ifdef OMH_WASI_BUILD_IMAGE
// This CI-only helper compiles the pinned guest and tests the serialized
// bytes in memory with the same configuration as the shipping launcher.
int compile_image(const fs::path& input, const fs::path& output) {
    const auto size = fs::file_size(input);
    if (!size || size > kModule) return 2;
    std::vector<uint8_t> bytes(static_cast<size_t>(size));
    std::ifstream source(input, std::ios::binary);
    if (!source.read(reinterpret_cast<char*>(bytes.data()), static_cast<std::streamsize>(bytes.size())))
        return 2;
    auto builder = make_engine(true);
    auto runtime = make_engine(true);
    if (!builder || !runtime) return 3;
    wasmtime_module_t* raw = nullptr;
    Owned<wasmtime_error_t, wasmtime_error_delete> compile(
        wasmtime_module_new(builder.get(), bytes.data(), bytes.size(), &raw), wasmtime_error_delete);
    Owned<wasmtime_module_t, wasmtime_module_delete> module(raw, wasmtime_module_delete);
    if (compile || !module) return 4;
    wasm_byte_vec_t image{};
    Owned<wasmtime_error_t, wasmtime_error_delete> serialize(
        wasmtime_module_serialize(module.get(), &image), wasmtime_error_delete);
    if (serialize) return 5;
    const Owned<wasm_byte_vec_t, wasm_byte_vec_delete> image_contents(&image, wasm_byte_vec_delete);
    raw = nullptr;
    Owned<wasmtime_error_t, wasmtime_error_delete> deserialize(
        wasmtime_module_deserialize(runtime.get(), reinterpret_cast<const uint8_t*>(image.data), image.size, &raw),
        wasmtime_error_delete);
    Owned<wasmtime_module_t, wasmtime_module_delete> round_trip(raw, wasmtime_module_delete);
    if (deserialize || !round_trip) return 6;
    std::ofstream destination(output, std::ios::binary | std::ios::trunc);
    destination.write(image.data, static_cast<std::streamsize>(image.size));
    destination.close();
    return destination ? 0 : 7;
}
#else
constexpr size_t kSource = 64 * 1024;
constexpr size_t kOutput = 256 * 1024;
constexpr int64_t kMemory = 128 * 1024 * 1024;

bool plain_path(const fs::path& path, bool directory) {
#ifdef _WIN32
    const DWORD attr = GetFileAttributesW(path.c_str());
    if (attr == INVALID_FILE_ATTRIBUTES || (attr & FILE_ATTRIBUTE_REPARSE_POINT)) return false;
#endif
    std::error_code ec;
    const auto info = fs::symlink_status(path, ec);
    return !ec && (directory ? fs::is_directory(info) : fs::is_regular_file(info));
}

// Check the finite manifest tree for link/reparse entries before preopening.
// This is not race protection against other host processes: CI verifies a
// private artifact bundle; shipping requires equivalent immutable staging.
bool plain_stdlib(const fs::path& path) {
    if (!plain_path(path, true)) return false;
    size_t entries = 0;
    uintmax_t bytes = 0;
    for (const auto& entry : fs::recursive_directory_iterator(path)) {
        if (++entries > 10000) return false;
        if (plain_path(entry.path(), true)) continue;
        if (!plain_path(entry.path(), false)) return false;
        const auto size = entry.file_size();
        if (size > kModule || bytes > kModule - size) return false;
        bytes += size;
    }
    return entries != 0;
}

struct Output {
    std::array<unsigned char, kOutput> stdout_bytes{};
    std::array<unsigned char, kOutput> stderr_bytes{};
    size_t stdout_size = 0;
    size_t stderr_size = 0;
    bool overflow = false;
};
struct Stream {
    Output* total;
    bool is_stderr;
};
ptrdiff_t capture(void* data, const unsigned char* bytes, size_t length) {
    auto* stream = static_cast<Stream*>(data);
    auto& total = *stream->total;
    if (total.overflow || length > kOutput - total.stdout_size - total.stderr_size) {
        total.overflow = true;
        return -1;
    }
    if (!length) return 0;
    auto& buf = stream->is_stderr ? total.stderr_bytes : total.stdout_bytes;
    auto& end = stream->is_stderr ? total.stderr_size : total.stdout_size;
    std::memcpy(buf.data() + end, bytes, length);
    end += length;
    return static_cast<ptrdiff_t>(length);
}

int reject(int code, const char* reason) {
    std::cerr << "Python WASI broker: " << reason << '\n';
    return code;
}
bool write_output(const Output& output) {
    return std::fwrite(output.stdout_bytes.data(), 1, output.stdout_size, stdout) == output.stdout_size &&
           std::fwrite(output.stderr_bytes.data(), 1, output.stderr_size, stderr) == output.stderr_size &&
           std::fflush(stdout) == 0 && std::fflush(stderr) == 0;
}

int run(const fs::path& module_path, const fs::path& stdlib_path) {
    if (!module_path.is_absolute() || !stdlib_path.is_absolute() ||
        !plain_path(module_path, false) || !plain_stdlib(stdlib_path))
        return reject(2, "invalid sealed runtime paths");
#ifdef _WIN32
    if (_setmode(_fileno(stdin), _O_BINARY) == -1 ||
        _setmode(_fileno(stdout), _O_BINARY) == -1 ||
        _setmode(_fileno(stderr), _O_BINARY) == -1)
        return reject(2, "cannot configure binary pipes");
#endif
    std::array<char, kSource + 1> source{};
    std::cin.read(source.data(), static_cast<std::streamsize>(source.size()));
    const auto source_size = static_cast<size_t>(std::cin.gcount());
    if (std::cin.bad() || !std::cin.eof() || source_size > kSource)
        return reject(2, "input exceeds limit or is unreadable");

#ifndef OMH_WASI_EMBEDDED_IMAGE
    const auto module_size = fs::file_size(module_path);
    if (!module_size || module_size > kModule) return reject(2, "invalid module size");
    std::vector<uint8_t> module_bytes(static_cast<size_t>(module_size));
    std::ifstream module_file(module_path, std::ios::binary);
    if (!module_file.read(reinterpret_cast<char*>(module_bytes.data()),
            static_cast<std::streamsize>(module_bytes.size())) ||
        module_file.peek() != std::char_traits<char>::eof() || module_file.bad())
        return reject(2, "module unreadable or changed");

#endif

    // Heap allocation avoids approaching the Windows process's default stack.
    // It outlives the store and any WASI callback invoked by the store.
    auto output = std::make_unique<Output>();
    Stream standard{output.get(), false}, errors{output.get(), true};
#ifdef OMH_WASI_EMBEDDED_IMAGE
    auto engine = make_engine(true);
#else
    auto engine = make_engine(false);
#endif
    if (!engine) return reject(2, "engine unavailable");
    wasmtime_module_t* raw_module = nullptr;
#ifdef OMH_WASI_EMBEDDED_IMAGE
    // Serialized Wasmtime code is executable native material. Only deserialize
    // the image linked into this verified PE, never bytes from a caller's path.
    const auto image = FindResourceW(nullptr, MAKEINTRESOURCEW(201), MAKEINTRESOURCEW(10));
    if (!image) return reject(2, "sealed embedded image missing");
    const auto loaded = LoadResource(nullptr, image);
    const auto image_bytes = loaded ? static_cast<const uint8_t*>(LockResource(loaded)) : nullptr;
    const DWORD image_size = SizeofResource(nullptr, image);
    if (!image_bytes || !image_size || image_size > 128ULL * 1024 * 1024)
        return reject(2, "sealed embedded image invalid");
    Owned<wasmtime_error_t, wasmtime_error_delete> prepare(
        wasmtime_module_deserialize(engine.get(), image_bytes, image_size, &raw_module),
        wasmtime_error_delete);
#else
    Owned<wasmtime_error_t, wasmtime_error_delete> prepare(
        wasmtime_module_new(engine.get(), module_bytes.data(), module_bytes.size(), &raw_module),
        wasmtime_error_delete);
#endif
    Owned<wasmtime_module_t, wasmtime_module_delete> module(raw_module, wasmtime_module_delete);
    if (prepare || !module) return reject(2, "runtime module preparation failed");

    Owned<wasmtime_store_t, wasmtime_store_delete> store(wasmtime_store_new(engine.get(), nullptr, nullptr), wasmtime_store_delete);
    if (!store) return reject(2, "store unavailable");
    wasmtime_store_limiter(store.get(), kMemory, 65536, 1, 1, 1);
    auto* context = wasmtime_store_context(store.get());
    Owned<wasmtime_error_t, wasmtime_error_delete> fuel(wasmtime_context_set_fuel(context, kFuel), wasmtime_error_delete);
    if (fuel) return reject(2, "fuel limit unavailable");
    Owned<wasi_config_t, wasi_config_delete> wasi(wasi_config_new(), wasi_config_delete);
    if (!wasi) return reject(2, "WASI unavailable");
    const char* args[] = {"/usr/local/bin/python3.13", "-I", "-S", "-B", "-u", "-"};
    wasi_config_set_argv(wasi.get(), sizeof(args) / sizeof(*args), args);
    // No inherited descriptors or environment, no registered native add-ons,
    // and no network/listener capabilities. The only preopen is the stdlib.
    const auto stdlib_utf8 = stdlib_path.u8string();
    if (!wasi_config_preopen_dir(wasi.get(), stdlib_utf8.c_str(), "/usr/local/lib", false))
        return reject(2, "readonly stdlib preopen failed");
    wasm_byte_vec_t input{};
    wasm_byte_vec_new(&input, source_size, source.data());
    wasi_config_set_stdin_bytes(wasi.get(), &input);
    wasi_config_set_stdout_custom(wasi.get(), capture, &standard, nullptr);
    wasi_config_set_stderr_custom(wasi.get(), capture, &errors, nullptr);
    Owned<wasmtime_error_t, wasmtime_error_delete> attach(wasmtime_context_set_wasi(context, wasi.release()), wasmtime_error_delete);
    if (attach) return reject(2, "WASI configuration failed");

    Owned<wasmtime_linker_t, wasmtime_linker_delete> linker(wasmtime_linker_new(engine.get()), wasmtime_linker_delete);
    if (!linker) return reject(2, "linker unavailable");
    Owned<wasmtime_error_t, wasmtime_error_delete> link(wasmtime_linker_define_wasi(linker.get()), wasmtime_error_delete);
    if (link) return reject(2, "WASIp1 linker initialization failed");
    wasm_trap_t* raw_trap = nullptr;
    wasmtime_instance_t instance{};
    Owned<wasmtime_error_t, wasmtime_error_delete> instantiate(
        wasmtime_linker_instantiate(linker.get(), context, module.get(), &instance, &raw_trap),
        wasmtime_error_delete);
    Owned<wasm_trap_t, wasm_trap_delete> trap(raw_trap, wasm_trap_delete);
    if (instantiate || trap) return reject(3, "runtime instantiation failed");

    wasmtime_extern_t entry{};
    if (!wasmtime_instance_export_get(context, &instance, "_start", 6, &entry))
        return reject(2, "runtime entry point missing");
    if (entry.kind != WASMTIME_EXTERN_FUNC) {
        wasmtime_extern_delete(&entry);
        return reject(2, "invalid runtime entry point");
    }
    const auto start = entry.of.func;
    wasmtime_extern_delete(&entry);
    raw_trap = nullptr;
    Owned<wasmtime_error_t, wasmtime_error_delete> result(
        wasmtime_func_call(context, &start, nullptr, 0, nullptr, 0, &raw_trap),
        wasmtime_error_delete);
    trap.reset(raw_trap);
    if (output->overflow) return reject(4, "combined output limit exceeded");
    if (!write_output(*output)) return reject(3, "cannot deliver result");
    if (trap) {
        wasmtime_trap_code_t code{};
        if (wasmtime_trap_code(trap.get(), &code) && code == WASMTIME_TRAP_CODE_OUT_OF_FUEL)
            return reject(3, "fuel limit reached");
        return reject(3, "runtime trapped");
    }
    int status = -1;
    if (result && !(wasmtime_error_exit_status(result.get(), &status) && status == 0))
        return reject(3, "guest failed");
    return 0;
}
#endif
}
#ifdef _WIN32
int wmain(int argc, wchar_t** argv) {
#else
int main(int argc, char** argv) {
#endif
#ifdef OMH_WASI_BUILD_IMAGE
    if (argc != 3) return 1;
    try {
        return compile_image(fs::path(argv[1]), fs::path(argv[2]));
    } catch (const std::exception&) {
        return 8;
    }
#else
    if (argc != 3) return reject(2, "expected a runtime module and stdlib path");
    try {
        return run(fs::path(argv[1]), fs::path(argv[2]));
    } catch (const std::exception&) {
        return reject(2, "host configuration or I/O failure");
    }
#endif
}
