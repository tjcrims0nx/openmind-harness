// Windows 10/Server 2019 or newer, x64. The host supplies only a workspace
// identity and an approved script. The child receives no host environment.
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <userenv.h>
#include <sddl.h>
#include <aclapi.h>
#include <cstdio>
#include <algorithm>
#include <string>
#include <vector>
#include <stdexcept>
#pragma comment(lib, "userenv.lib")
#pragma comment(lib, "advapi32.lib")
#pragma comment(lib, "ole32.lib")

struct Failure : std::runtime_error {
    DWORD code;
    Failure(const char* stage, DWORD code) : std::runtime_error(stage), code(code) {}
};
static void require(bool ok, const char* stage) {
    if (!ok) throw Failure(stage, GetLastError());
}
struct Handle {
    HANDLE value;
    explicit Handle(HANDLE value = nullptr) : value(value) {}
    Handle(const Handle&) = delete;
    ~Handle() { if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value); }
};
struct ContainerSid {
    PSID value = nullptr;
    ~ContainerSid() { if (value) FreeSid(value); }
};
struct Attributes {
    std::vector<BYTE> storage;
    LPPROC_THREAD_ATTRIBUTE_LIST list;
    explicit Attributes(DWORD count) {
        SIZE_T size = 0;
        InitializeProcThreadAttributeList(nullptr, count, 0, &size);
        require(size > 0, "attribute list size");
        storage.resize(size);
        list = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(storage.data());
        require(InitializeProcThreadAttributeList(list, count, 0, &size), "attribute list");
    }
    void add(DWORD_PTR name, void* value, SIZE_T size) {
        require(UpdateProcThreadAttribute(list, 0, name, value, size, nullptr, nullptr), "security attributes");
    }
    ~Attributes() { DeleteProcThreadAttributeList(list); }
};

static void limits(HANDLE job, bool aggregate) {
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION info{};
    auto& base = info.BasicLimitInformation;
    base.LimitFlags = JOB_OBJECT_LIMIT_ACTIVE_PROCESS | JOB_OBJECT_LIMIT_JOB_MEMORY;
    base.ActiveProcessLimit = aggregate ? 16 : 4;
    info.JobMemoryLimit = SIZE_T(aggregate ? 512 : 128) * 1024 * 1024;
    if (!aggregate) {
        base.LimitFlags |= JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_JOB_TIME;
        base.PerJobUserTimeLimit.QuadPart = 10LL * 10000000;
    }
    require(SetInformationJobObject(job, JobObjectExtendedLimitInformation, &info, sizeof(info)), "job limits");
    if (aggregate) {
        JOBOBJECT_CPU_RATE_CONTROL_INFORMATION cpu{};
        cpu.ControlFlags = JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP;
        cpu.CpuRate = 5000;
        require(SetInformationJobObject(job, JobObjectCpuRateControlInformation, &cpu, sizeof(cpu)), "aggregate CPU limit");
    }
}

static std::wstring sidString(PSID sid) {
    LPWSTR raw = nullptr;
    require(ConvertSidToStringSidW(sid, &raw), "security identity");
    std::wstring text(raw);
    LocalFree(raw);
    return text;
}
static std::wstring userSid() {
    Handle token;
    require(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token.value), "user token");
    DWORD size = 0;
    GetTokenInformation(token.value, TokenUser, nullptr, 0, &size);
    std::vector<BYTE> buffer(size);
    require(GetTokenInformation(token.value, TokenUser, buffer.data(), size, &size), "user identity");
    return sidString(reinterpret_cast<TOKEN_USER*>(buffer.data())->User.Sid);
}

static int execute(const std::wstring& id, const std::wstring& script, DWORD parentPid, DWORD timeoutMs) {
    require(parentPid && timeoutMs >= 100 && timeoutMs <= 300000, "lifecycle");
    Handle parent(OpenProcess(SYNCHRONIZE, FALSE, parentPid));
    require(parent.value != nullptr, "host lifetime");
    require(id.size() == 64 && id.find_first_not_of(L"0123456789abcdef") == std::wstring::npos, "workspace identity");
    require(!script.empty() && script.size() <= 8192, "script size");
    std::wstring name = L"OpenMind.Harness." + id.substr(0, 40);
    ContainerSid sid;
    HRESULT hr = CreateAppContainerProfile(name.c_str(), name.c_str(), L"OMH execution workspace", nullptr, 0, &sid.value);
    if (hr == HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS))
        hr = DeriveAppContainerSidFromAppContainerName(name.c_str(), &sid.value);
    if (FAILED(hr)) { throw Failure("AppContainer profile", static_cast<DWORD>(hr)); }
    auto sidText = sidString(sid.value);
    PWSTR folder = nullptr;
    require(SUCCEEDED(GetAppContainerFolderPath(sidText.c_str(), &folder)), "AppContainer workspace");
    std::wstring workspace(folder);
    CoTaskMemFree(folder);

    std::wstring aggregateName = L"Local\\OpenMind.Harness.Execution.v1." + userSid();
    Handle aggregate(CreateJobObjectW(nullptr, aggregateName.c_str()));
    Handle job(CreateJobObjectW(nullptr, nullptr));
    require(aggregate.value && job.value, "job creation");
    limits(aggregate.value, true);
    limits(job.value, false);

    wchar_t system[MAX_PATH], windows[MAX_PATH];
    UINT sysSize = GetSystemDirectoryW(system, MAX_PATH);
    UINT winSize = GetWindowsDirectoryW(windows, MAX_PATH);
    require(sysSize && sysSize < MAX_PATH && winSize && winSize < MAX_PATH, "system directory");
    std::wstring exe = std::wstring(system) + L"\\cmd.exe";
    std::wstring command = L"\"" + exe + L"\" /D /V:OFF /S /C \"" + script + L"\"";
    std::wstring env;
    // Windows initializes AppContainer profiles using well-known environment
    // paths. Keep user state inside the private profile and sort the UTF-16
    // environment block as required by CreateProcessW.
    std::vector<std::wstring> variables = {
        L"APPDATA=" + workspace, L"LOCALAPPDATA=" + workspace, L"USERPROFILE=" + workspace,
        L"ComSpec=" + exe, L"PATH=" + std::wstring(system), L"SystemDrive=" + std::wstring(windows,2),
        L"SystemRoot=" + std::wstring(windows), L"windir=" + std::wstring(windows),
        L"TEMP=" + workspace, L"TMP=" + workspace
    };
    for (auto key : {L"ProgramData",L"ProgramFiles",L"ProgramFiles(x86)",L"ProgramW6432",L"PUBLIC",L"ALLUSERSPROFILE"}) {
        wchar_t path[MAX_PATH];
        DWORD n=GetEnvironmentVariableW(key,path,MAX_PATH);
        if (n && n < MAX_PATH) variables.push_back(std::wstring(key)+L"="+path);
    }
    std::sort(variables.begin(), variables.end(), [](const std::wstring& a,const std::wstring& b){return _wcsicmp(a.c_str(),b.c_str())<0;});
    for (const auto& entry : variables) {
        env.append(entry);
        env.push_back(0);
    }
    env.push_back(0);
    SECURITY_CAPABILITIES security{};
    security.AppContainerSid = sid.value; // No network or other capabilities.
    DWORD restrictPackages = PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT;
    HANDLE jobs[] = {aggregate.value, job.value};
    HANDLE io[] = {GetStdHandle(STD_INPUT_HANDLE), GetStdHandle(STD_OUTPUT_HANDLE), GetStdHandle(STD_ERROR_HANDLE)};
    for (auto handle : io)
        require(SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT), "standard handles");

    Attributes attrs(4);
    attrs.add(PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, &security, sizeof(security));
    attrs.add(PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY, &restrictPackages, sizeof(restrictPackages));
    attrs.add(PROC_THREAD_ATTRIBUTE_JOB_LIST, jobs, sizeof(jobs));
    attrs.add(PROC_THREAD_ATTRIBUTE_HANDLE_LIST, io, sizeof(io));
    STARTUPINFOEXW start{};
    start.StartupInfo.cb = sizeof(start);
    start.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    start.StartupInfo.hStdInput = io[0];
    start.StartupInfo.hStdOutput = io[1];
    start.StartupInfo.hStdError = io[2];
    start.lpAttributeList = attrs.list;
    PROCESS_INFORMATION child{};
    // Both jobs and the capability-free LPAC token apply at creation.
    require(CreateProcessW(exe.c_str(), &command[0], nullptr, nullptr, TRUE,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT,
            &env[0], workspace.c_str(), &start.StartupInfo, &child), "contained process creation");
    Handle process(child.hProcess), thread(child.hThread);
    HANDLE wait[] = {process.value, parent.value};
    DWORD result = WaitForMultipleObjects(2, wait, FALSE, timeoutMs);
    if (result == WAIT_TIMEOUT || result == WAIT_OBJECT_0 + 1) return 124;
    require(result == WAIT_OBJECT_0, "process wait");
    DWORD code;
    require(GetExitCodeProcess(process.value, &code), "process outcome");
    return static_cast<int>(code);
}
int wmain(int argc, wchar_t** argv) {
    try {
        require(SUCCEEDED(CoInitializeEx(nullptr, COINIT_MULTITHREADED)), "COM initialization");
        require(argc == 5, "arguments");
        return execute(argv[1], argv[2], std::stoul(argv[3]), std::stoul(argv[4]));
    } catch (const Failure& e) {
        fprintf(stderr, "Windows sandbox unavailable (%s, OS error %lu).\n", e.what(), e.code);
        return 125;
    } catch (const std::exception&) {
        fputs("Invalid sandbox invocation.\n", stderr);
        return 125;
    }
}
