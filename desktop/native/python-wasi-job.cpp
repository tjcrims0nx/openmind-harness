// Native outer Windows supervisor, separate from Wasmtime's guest limits.
// Launch only a sealed, trusted sibling, never a renderer-selected executable.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <array>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

namespace {
constexpr SIZE_T kCommittedBytes = 512ULL * 1024 * 1024;
constexpr LONGLONG kCpuTicks = 8LL * 10000000;
constexpr DWORD kWallMilliseconds = 10000;
constexpr int kWallExit = 124;
constexpr int kCpuExit = 125;
constexpr int kSetupExit = 126;

struct Handle {
    HANDLE value = nullptr;
    ~Handle() { if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value); }
    Handle() = default;
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
};
void check(bool ok, const char* stage) {
    if (!ok) {
        const DWORD error = GetLastError();
        std::cerr << "Python Windows host job: " << stage << " (" << error << ")\n";
        throw std::runtime_error(stage);
    }
}
struct Attributes {
    std::vector<unsigned char> storage;
    LPPROC_THREAD_ATTRIBUTE_LIST value = nullptr;
    Attributes() {
        SIZE_T bytes = 0;
        InitializeProcThreadAttributeList(nullptr, 2, 0, &bytes);
        check(bytes != 0, "attribute sizing");
        storage.resize(bytes);
        auto* memory = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(storage.data());
        check(InitializeProcThreadAttributeList(memory, 2, 0, &bytes) != FALSE,
              "attribute initialization");
        value = memory;
    }
    ~Attributes() { if (value) DeleteProcThreadAttributeList(value); }
};
bool absolute_local(const std::wstring& path) {
    return path.size() > 3 &&
           ((path[0] >= L'A' && path[0] <= L'Z') || (path[0] >= L'a' && path[0] <= L'z')) &&
           path[1] == L':' && path[2] == L'\\' && path.find(L'"') == std::wstring::npos;
}
std::wstring quoted(const std::wstring& path) {
    const auto end = path.find_last_not_of(L'\\');
    // Windows CRT quote parsing requires doubling the trailing backslashes
    // immediately before our closing quote.
    const auto trailing = end == std::wstring::npos ? path.size() : path.size() - end - 1;
    return L"\"" + path + std::wstring(trailing, L'\\') + L"\"";
}
void duplicate_pipe(DWORD which, Handle& copy) {
    HANDLE original = GetStdHandle(which);
    if (!original || original == INVALID_HANDLE_VALUE || GetFileType(original) != FILE_TYPE_PIPE)
        throw std::runtime_error("expected redirected standard pipes");
    HANDLE self = GetCurrentProcess();
    check(DuplicateHandle(self, original, self, &copy.value, 0, TRUE, DUPLICATE_SAME_ACCESS) != FALSE,
          "pipe duplication");
}

int run(const std::wstring& module, const std::wstring& stdlib) {
    if (!absolute_local(module) || !absolute_local(stdlib))
        throw std::runtime_error("expected absolute local runtime paths");
    std::array<wchar_t, 32768> path{};
    const DWORD length = GetModuleFileNameW(nullptr, path.data(), static_cast<DWORD>(path.size()));
    check(length != 0 && length < path.size(), "supervisor path");
    const std::wstring self(path.data(), length);
    if (!absolute_local(self)) throw std::runtime_error("unexpected supervisor location");
    const std::wstring directory = self.substr(0, self.find_last_of(L'\\'));
    const std::wstring host = directory + L"\\python-wasi.exe";
    const DWORD host_attributes = GetFileAttributesW(host.c_str());
    if (host_attributes == INVALID_FILE_ATTRIBUTES ||
        (host_attributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)))
        throw std::runtime_error("sealed sibling WASI host unavailable");

    Handle input, output, errors;
    duplicate_pipe(STD_INPUT_HANDLE, input);
    duplicate_pipe(STD_OUTPUT_HANDLE, output);
    duplicate_pipe(STD_ERROR_HANDLE, errors);
    Handle job;
    job.value = CreateJobObjectW(nullptr, nullptr);
    check(job.value != nullptr, "job creation");
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
    limits.BasicLimitInformation.LimitFlags =
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS |
        JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_JOB_TIME;
    limits.BasicLimitInformation.ActiveProcessLimit = 1;
    limits.BasicLimitInformation.PerJobUserTimeLimit.QuadPart = kCpuTicks;
    limits.JobMemoryLimit = kCommittedBytes;
    check(SetInformationJobObject(job.value, JobObjectExtendedLimitInformation,
          &limits, sizeof(limits)) != FALSE, "set host job resource limits");
    JOBOBJECT_END_OF_JOB_TIME_INFORMATION timed{};
    timed.EndOfJobTimeAction = JOB_OBJECT_TERMINATE_AT_END_OF_JOB;
    check(SetInformationJobObject(job.value, JobObjectEndOfJobTimeInformation,
          &timed, sizeof(timed)) != FALSE, "set host job time action");

    Attributes attributes;
    HANDLE streams[] = {input.value, output.value, errors.value};
    check(UpdateProcThreadAttribute(attributes.value, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
          streams, sizeof(streams), nullptr, nullptr) != FALSE, "allowlist standard pipes");
    check(UpdateProcThreadAttribute(attributes.value, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST,
          &job.value, sizeof(job.value), nullptr, nullptr) != FALSE, "require atomic job membership");
    STARTUPINFOEXW startup{};
    startup.StartupInfo.cb = sizeof(startup);
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = input.value;
    startup.StartupInfo.hStdOutput = output.value;
    startup.StartupInfo.hStdError = errors.value;
    startup.lpAttributeList = attributes.value;

    // No host secrets and no PATH fallback. The host loads its sealed
    // app-local DLL; the Windows loader provides system libraries normally.
    std::array<wchar_t, 32768> windows{};
    const UINT windows_length = GetWindowsDirectoryW(windows.data(), static_cast<UINT>(windows.size()));
    check(windows_length != 0 && windows_length < windows.size(), "system root");
    std::wstring environment = L"SystemRoot=" + std::wstring(windows.data(), windows_length);
    environment.push_back(L'\0');
    environment.push_back(L'\0');
    auto command = quoted(host) + L" " + quoted(module) + L" " + quoted(stdlib);
    PROCESS_INFORMATION pi{};
    // No CREATE_BREAKAWAY_FROM_JOB or unsupervised fallback. Nested-job or
    // platform incompatibility fails CreateProcessW with the child not running.
    check(CreateProcessW(host.c_str(), command.data(), nullptr, nullptr, TRUE,
          EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED | CREATE_NO_WINDOW |
          CREATE_UNICODE_ENVIRONMENT, environment.data(), directory.c_str(), &startup.StartupInfo, &pi) != FALSE,
          "create supervised host");
    Handle process, thread;
    process.value = pi.hProcess;
    thread.value = pi.hThread;
    BOOL contained = FALSE;
    if (!IsProcessInJob(process.value, job.value, &contained) || !contained) {
        // Also terminate explicitly if the child unexpectedly isn't in the job.
        const BOOL stopped = TerminateProcess(process.value, kSetupExit);
        if (stopped) WaitForSingleObject(process.value, 5000);
        throw std::runtime_error("host job membership not verified");
    }
    check(ResumeThread(thread.value) == 1, "resume verified host");
    const DWORD state = WaitForSingleObject(process.value, kWallMilliseconds);
    if (state == WAIT_TIMEOUT) {
        check(TerminateJobObject(job.value, kWallExit) != FALSE, "stop timed-out host job");
        check(WaitForSingleObject(process.value, 5000) == WAIT_OBJECT_0, "wait after job termination");
        return kWallExit;
    }
    check(state == WAIT_OBJECT_0, "wait for supervised host");
    DWORD code = 0;
    check(GetExitCodeProcess(process.value, &code) != FALSE, "query host exit");
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION usage{};
    check(QueryInformationJobObject(job.value, JobObjectBasicAccountingInformation,
          &usage, sizeof(usage), nullptr) != FALSE, "query aggregate job usage");
    if (code != 0 && usage.TotalUserTime.QuadPart >= kCpuTicks) return kCpuExit;
    if (code > 4) throw std::runtime_error("supervised host did not report a valid exit");
    return static_cast<int>(code);
}
} // namespace

int wmain(int argc, wchar_t** argv) {
    if (argc != 3) return kSetupExit;
    try {
        return run(argv[1], argv[2]);
    } catch (const std::exception& error) {
        std::cerr << "Python Windows host job: " << error.what() << '\n';
        return kSetupExit;
    }
}
