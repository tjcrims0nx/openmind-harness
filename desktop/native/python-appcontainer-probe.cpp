// Windows native isolation acceptance prototype. Fixed test payload only.
// Not an execution API: no arbitrary source, renderer IPC, or fallback.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <userenv.h>
#include <iostream>
#include <string>
#include <vector>
#include <stdexcept>
#pragma comment(lib, "userenv.lib")
#pragma comment(lib, "advapi32.lib")

struct Handle {
    HANDLE h = nullptr;
    ~Handle() { if (h && h != INVALID_HANDLE_VALUE) CloseHandle(h); }
    Handle() = default;
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
};
static void check(bool ok, const char* stage) {
    if (!ok) {
        std::cerr << stage << ": Win32 error " << GetLastError() << "\n";
        throw std::runtime_error(stage);
    }
}
struct Profile {
    std::wstring name;
    PSID sid = nullptr;
    bool created = false;
    ~Profile() {
        if (sid) FreeSid(sid);
        if (created && FAILED(DeleteAppContainerProfile(name.c_str()))) {
            std::cerr << "AppContainer profile cleanup failed\n";
        }
    }
};
struct Attributes {
    std::vector<unsigned char> storage;
    LPPROC_THREAD_ATTRIBUTE_LIST list = nullptr;
    Attributes() {
        SIZE_T size = 0;
        InitializeProcThreadAttributeList(nullptr, 2, 0, &size);
        check(size != 0, "attribute sizing");
        storage.resize(size);
        auto p = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(storage.data());
        check(InitializeProcThreadAttributeList(p, 2, 0, &size), "attribute initialization");
        list = p;
    }
    ~Attributes() { if (list) DeleteProcThreadAttributeList(list); }
};
static std::wstring quote(const std::wstring& s) {
    // CI supplies ordinary absolute paths and decimal port; reject ambiguous input.
    if (s.empty() || s.find(L'"') != std::wstring::npos || s.back() == L'\\')
        throw std::runtime_error("invalid test argument");
    return L"\"" + s + L"\"";
}

int wmain(int argc, wchar_t** argv) {
    if (argc != 4) return 2;
    try {
        const std::wstring root = argv[1];
        const std::wstring python = root + L"\\python.exe";
        const std::wstring script = root + L"\\omh-isolation-check.py";
        Profile profile;
        profile.name = L"OpenMindHarness.Python.Probe." + std::to_wstring(GetCurrentProcessId())
                     + L"." + std::to_wstring(GetTickCount64());
        HRESULT hr = CreateAppContainerProfile(profile.name.c_str(), profile.name.c_str(),
                      L"Disposable OpenMind Python acceptance probe", nullptr, 0, &profile.sid);
        if (FAILED(hr)) {
            std::cerr << "CreateAppContainerProfile HRESULT " << std::hex << hr << "\n";
            return 3;
        }
        profile.created = true;
        Handle job;
        job.h = CreateJobObjectW(nullptr, nullptr);
        check(job.h != nullptr, "CreateJobObject");
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
        limits.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS |
            JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_PROCESS_TIME;
        limits.BasicLimitInformation.ActiveProcessLimit = 1;
        limits.BasicLimitInformation.PerJobUserTimeLimit.QuadPart = 5LL * 10000000;
        limits.JobMemoryLimit = 512ULL * 1024 * 1024;
        check(SetInformationJobObject(job.h, JobObjectExtendedLimitInformation,
              &limits, sizeof(limits)), "SetInformationJobObject");

        SECURITY_CAPABILITIES caps{};
        caps.AppContainerSid = profile.sid; // No network or other capability SIDs.
        Attributes attrs;
        check(UpdateProcThreadAttribute(attrs.list, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
              &caps, sizeof(caps), nullptr, nullptr), "security capabilities");
        check(UpdateProcThreadAttribute(attrs.list, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST,
              &job.h, sizeof(job.h), nullptr, nullptr), "job list");

        STARTUPINFOEXW startup{};
        startup.StartupInfo.cb = sizeof(startup);
        startup.lpAttributeList = attrs.list;
        PROCESS_INFORMATION pi{};
        std::wstring command = quote(python) + L" -I -S -B " + quote(script)
                             + L" " + quote(argv[2]) + L" " + quote(argv[3]);
        // Windows needs profile environment fields to construct the AppContainer.
        // Forward only these OS-defined fields, never the complete broker environment.
        std::wstring env;
        for (const wchar_t* key : {L"APPDATA", L"LOCALAPPDATA", L"SystemRoot",
                                   L"TEMP", L"TMP", L"USERPROFILE"}) {
            DWORD n = GetEnvironmentVariableW(key, nullptr, 0);
            check(n > 0, "required OS profile environment variable missing");
            std::wstring value(n, L'\0');
            DWORD copied = GetEnvironmentVariableW(key, value.data(), n);
            check(copied > 0 && copied < n, "read OS profile environment");
            value.resize(copied);
            env.append(key).append(L"=").append(value).push_back(L'\0');
        }
        env.push_back(L'\0');
        check(CreateProcessW(python.c_str(), command.data(), nullptr, nullptr, FALSE,
              EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED | CREATE_NO_WINDOW |
              CREATE_UNICODE_ENVIRONMENT, env.data(), root.c_str(), &startup.StartupInfo, &pi),
              "CreateProcessW");
        Handle process, thread, token;
        process.h = pi.hProcess;
        thread.h = pi.hThread;
        check(OpenProcessToken(process.h, TOKEN_QUERY, &token.h), "OpenProcessToken");
        DWORD isContainer = 0, returned = 0;
        check(GetTokenInformation(token.h, TokenIsAppContainer, &isContainer,
              sizeof(isContainer), &returned), "TokenIsAppContainer");
        if (!isContainer) throw std::runtime_error("child is not AppContainer");
        DWORD length = 0;
        GetTokenInformation(token.h, TokenAppContainerSid, nullptr, 0, &length);
        check(length != 0, "container SID sizing");
        std::vector<unsigned char> sidBuffer(length);
        check(GetTokenInformation(token.h, TokenAppContainerSid, sidBuffer.data(),
              length, &returned), "container SID query");
        auto* info = reinterpret_cast<TOKEN_APPCONTAINER_INFORMATION*>(sidBuffer.data());
        check(EqualSid(info->TokenAppContainer, profile.sid), "container SID mismatch");
        BOOL inJob = FALSE;
        check(IsProcessInJob(process.h, job.h, &inJob) && inJob, "job membership");
        check(ResumeThread(thread.h) != DWORD(-1), "ResumeThread");
        DWORD wait = WaitForSingleObject(process.h, 10000);
        if (wait != WAIT_OBJECT_0) {
            check(TerminateJobObject(job.h, 124), "terminate timed out job");
            check(WaitForSingleObject(process.h, 5000) == WAIT_OBJECT_0, "wait after termination");
            throw std::runtime_error("Python timeout or wait error");
        }
        DWORD code = 0;
        check(GetExitCodeProcess(process.h, &code), "GetExitCodeProcess");
        std::cout << "AppContainer SID and Job Object verified; Python exit " << code << "\n";
        return code == 0 ? 0 : 1;
    } catch (const std::exception& e) {
        std::cerr << e.what() << "\n";
        return 1;
    }
}
