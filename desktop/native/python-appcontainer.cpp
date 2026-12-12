// Narrow native broker. The trusted desktop supervisor must enforce input/output,
// cancellation and permission/audit policy. Not automatically available to the UI.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <userenv.h>
#include <sddl.h>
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
static void requireRestrictedPackageAccess(HANDLE primary, PSID packageSid) {
    Handle impersonation;
    check(DuplicateToken(primary, SecurityImpersonation, &impersonation.h),
          "duplicate suspended container token");
    DWORD userBytes = 0;
    GetTokenInformation(primary, TokenUser, nullptr, 0, &userBytes);
    check(userBytes >= sizeof(TOKEN_USER), "user SID sizing");
    std::vector<unsigned char> userBuffer(userBytes);
    check(GetTokenInformation(primary, TokenUser, userBuffer.data(), userBytes, &userBytes),
          "user SID query");
    struct LocalString {
        LPWSTR value = nullptr;
        ~LocalString() { if (value) LocalFree(value); }
    } user, package;
    check(ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER*>(userBuffer.data())->User.Sid, &user.value),
          "format token user SID");
    check(ConvertSidToStringSidW(packageSid, &package.value), "format sandbox package SID");

    // AppContainer checks intersect the normal user and package permissions.
    // Grant the same explicit read bit to the process user in each descriptor;
    // vary only the package grant, and require both positive controls.
    auto reads = [&](const wchar_t* sid) {
        const std::wstring sddl = std::wstring(L"O:SYG:SYD:(A;;0x1;;;") +
            user.value + L")(A;;0x1;;;" + sid + L")";
        struct Descriptor {
            PSECURITY_DESCRIPTOR value = nullptr;
            ~Descriptor() { if (value) LocalFree(value); }
        } descriptor;
        check(ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.c_str(),
              SDDL_REVISION_1, &descriptor.value, nullptr), "package probe descriptor");
        GENERIC_MAPPING mapping{FILE_READ_DATA, FILE_WRITE_DATA, FILE_EXECUTE, FILE_ALL_ACCESS};
        PRIVILEGE_SET privileges{};
        DWORD privilegeBytes = sizeof(privileges);
        DWORD granted = 0;
        BOOL allowed = FALSE;
        check(AccessCheck(descriptor.value, impersonation.h, FILE_READ_DATA,
              &mapping, &privileges, &privilegeBytes, &granted, &allowed),
              "package access probe");
        return allowed != FALSE && (granted & FILE_READ_DATA) != 0;
    };
    const bool packageAllowed = reads(package.value);
    const bool restrictedAllowed = reads(L"S-1-15-2-2");
    const bool ordinaryAllowed = reads(L"S-1-15-2-1");
    if (!packageAllowed || !restrictedAllowed || ordinaryAllowed) {
        std::cerr << "Restricted package probe: own=" << packageAllowed
                  << " restricted=" << restrictedAllowed << " ordinary=" << ordinaryAllowed << "\n";
        throw std::runtime_error("suspended child did not pass restricted package controls");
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
        InitializeProcThreadAttributeList(nullptr, 5, 0, &size);
        check(size != 0, "attribute sizing");
        storage.resize(size);
        auto p = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(storage.data());
        check(InitializeProcThreadAttributeList(p, 5, 0, &size), "attribute initialization");
        list = p;
    }
    ~Attributes() { if (list) DeleteProcThreadAttributeList(list); }
};
static std::wstring quote(const std::wstring& s) {
    // No shell. The runtime directory comes only from the trusted supervisor.
    if (s.empty() || s.find(L'"') != std::wstring::npos || s.back() == L'\\')
        throw std::runtime_error("invalid runtime argument");
    return L"\"" + s + L"\"";
}

static void pipeHandle(DWORD stream, Handle& copy) {
    HANDLE original = GetStdHandle(stream);
    check(original && original != INVALID_HANDLE_VALUE &&
          GetFileType(original) == FILE_TYPE_PIPE, "expected broker pipe");
    HANDLE self = GetCurrentProcess();
    check(DuplicateHandle(self, original, self, &copy.h, 0, TRUE, DUPLICATE_SAME_ACCESS),
          "duplicate broker pipe");
}

#ifdef OMH_CI_LOADER_TRACE
// Compiled only as a second CI executable, for a fixed print(42) fixture.
static void traceChildLoader(HANDLE job) {
    const ULONGLONG deadline = GetTickCount64() + 10000;
    unsigned images = 0;
    while (GetTickCount64() < deadline) {
        DEBUG_EVENT event{};
        if (!WaitForDebugEvent(&event, 150)) {
            if (GetLastError() == ERROR_SEM_TIMEOUT) continue;
            throw std::runtime_error("wait for loader event failed");
        }
        DWORD disposition = DBG_CONTINUE;
        if (event.dwDebugEventCode == CREATE_PROCESS_DEBUG_EVENT) {
            if (event.u.CreateProcessInfo.hFile) CloseHandle(event.u.CreateProcessInfo.hFile);
        } else if (event.dwDebugEventCode == LOAD_DLL_DEBUG_EVENT) {
            HANDLE file = event.u.LoadDll.hFile;
            if (file) {
                if (images++ < 100) {
                    wchar_t path[32768]{};
                    DWORD n = GetFinalPathNameByHandleW(file, path, ARRAYSIZE(path), FILE_NAME_OPENED);
                    if (n && n < ARRAYSIZE(path)) {
                        std::wstring name(path, n);
                        name = name.substr(name.find_last_of(L"\\/") + 1);
                        std::string safe;
                        for (const wchar_t ch : name) {
                            if (!((ch >= L'a' && ch <= L'z') || (ch >= L'A' && ch <= L'Z') ||
                                  (ch >= L'0' && ch <= L'9') || ch == L'.' || ch == L'_' || ch == L'-')) {
                                safe.clear();
                                break;
                            }
                            safe.push_back(static_cast<char>(ch));
                        }
                        if (!safe.empty() && safe.size() <= 128) std::cerr << "loader image: " << safe << "\n";
                    }
                }
                CloseHandle(file);
            }
        } else if (event.dwDebugEventCode == EXCEPTION_DEBUG_EVENT) {
            const DWORD code = event.u.Exception.ExceptionRecord.ExceptionCode;
            if (code != EXCEPTION_BREAKPOINT) {
                std::cerr << "loader exception: 0x" << std::hex << code << "\n";
                disposition = DBG_EXCEPTION_NOT_HANDLED;
            }
        }
        const bool exited = event.dwDebugEventCode == EXIT_PROCESS_DEBUG_EVENT;
        check(ContinueDebugEvent(event.dwProcessId, event.dwThreadId, disposition), "continue loader event");
        if (exited) return;
    }
    check(TerminateJobObject(job, 124), "stop diagnostic job");
    throw std::runtime_error("loader trace time limit");
}
#endif

int wmain(int argc, wchar_t** argv) {
    if (argc != 2) return 2;
    try {
        const std::wstring root = argv[1];
        if (root.size() < 4 || root[1] != L':' || root[2] != L'\\' ||
            !((root[0] >= L'A' && root[0] <= L'Z') || (root[0] >= L'a' && root[0] <= L'z')))
            return 2;
        const DWORD rootAttributes = GetFileAttributesW(root.c_str());
        if (rootAttributes == INVALID_FILE_ATTRIBUTES ||
            !(rootAttributes & FILE_ATTRIBUTE_DIRECTORY) ||
            (rootAttributes & FILE_ATTRIBUTE_REPARSE_POINT)) return 2;
        const std::wstring python = root + L"\\python.exe";
        const DWORD pythonAttributes = GetFileAttributesW(python.c_str());
        if (pythonAttributes == INVALID_FILE_ATTRIBUTES ||
            (pythonAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT))) return 2;
        Handle input, output, error;
        pipeHandle(STD_INPUT_HANDLE, input);
        pipeHandle(STD_OUTPUT_HANDLE, output);
        pipeHandle(STD_ERROR_HANDLE, error);
        Profile profile;
        profile.name = L"OpenMindHarness.Python.Execution." + std::to_wstring(GetCurrentProcessId())
                     + L"." + std::to_wstring(GetTickCount64());
        HRESULT hr = CreateAppContainerProfile(profile.name.c_str(), profile.name.c_str(),
                      L"Disposable isolated OpenMind Python execution", nullptr, 0, &profile.sid);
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
            JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_JOB_TIME;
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

        DWORD appPackagePolicy = PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT;
        check(UpdateProcThreadAttribute(attrs.list, 0, PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY,
              &appPackagePolicy, sizeof(appPackagePolicy), nullptr, nullptr), "less privileged container");
        DWORD childPolicy = PROCESS_CREATION_CHILD_PROCESS_RESTRICTED;
        check(UpdateProcThreadAttribute(attrs.list, 0, PROC_THREAD_ATTRIBUTE_CHILD_PROCESS_POLICY,
              &childPolicy, sizeof(childPolicy), nullptr, nullptr), "child process policy");
        HANDLE pipes[] = {input.h, output.h, error.h};
        check(UpdateProcThreadAttribute(attrs.list, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
              pipes, sizeof(pipes), nullptr, nullptr), "stdio handle list");

        STARTUPINFOEXW startup{};
        startup.StartupInfo.cb = sizeof(startup);
        startup.lpAttributeList = attrs.list;
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.StartupInfo.hStdInput = input.h;
        startup.StartupInfo.hStdOutput = output.h;
        startup.StartupInfo.hStdError = error.h;
        PROCESS_INFORMATION pi{};
        std::wstring command = quote(python) + L" -I -S -B -u -";
        // Windows needs profile environment fields to construct the AppContainer.
        // Forward only these OS-defined fields, never the complete broker environment.
        std::wstring env;
        for (const wchar_t* key : {L"APPDATA", L"LOCALAPPDATA", L"SystemRoot",
                                   L"USERPROFILE"}) {
            DWORD n = GetEnvironmentVariableW(key, nullptr, 0);
            check(n > 0, "required OS profile environment variable missing");
            std::wstring value(n, L'\0');
            DWORD copied = GetEnvironmentVariableW(key, value.data(), n);
            check(copied > 0 && copied < n, "read OS profile environment");
            value.resize(copied);
            env.append(key).append(L"=").append(value).push_back(L'\0');
        }
        env.push_back(L'\0');
        // This broker uses only explicit redirected pipes. Start without an
        // inherited or attached console, which is unnecessary in LPAC.
        DWORD launchFlags = EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED |
                            DETACHED_PROCESS | CREATE_UNICODE_ENVIRONMENT;
#ifdef OMH_CI_LOADER_TRACE
        launchFlags |= DEBUG_ONLY_THIS_PROCESS;
#endif
        check(CreateProcessW(python.c_str(), command.data(), nullptr, nullptr, TRUE,
              launchFlags, env.data(), root.c_str(), &startup.StartupInfo, &pi),
              "CreateProcessW");
        Handle process, thread, token;
        process.h = pi.hProcess;
        thread.h = pi.hThread;
        check(OpenProcessToken(process.h, TOKEN_QUERY | TOKEN_DUPLICATE, &token.h), "OpenProcessToken");
        DWORD isContainer = 0, returned = 0;
        check(GetTokenInformation(token.h, TokenIsAppContainer, &isContainer,
              sizeof(isContainer), &returned), "TokenIsAppContainer");
        if (!isContainer) throw std::runtime_error("child is not AppContainer");
        DWORD capabilitiesLength = 0;
        GetTokenInformation(token.h, TokenCapabilities, nullptr, 0, &capabilitiesLength);
        check(capabilitiesLength >= sizeof(DWORD), "token capability sizing");
        std::vector<unsigned char> capabilityBuffer(capabilitiesLength);
        check(GetTokenInformation(token.h, TokenCapabilities, capabilityBuffer.data(),
              capabilitiesLength, &returned), "token capability query");
        const auto* groups = reinterpret_cast<const TOKEN_GROUPS*>(capabilityBuffer.data());
        if (groups->GroupCount != 0) throw std::runtime_error("unexpected capability SID");
        DWORD length = 0;
        GetTokenInformation(token.h, TokenAppContainerSid, nullptr, 0, &length);
        check(length != 0, "container SID sizing");
        std::vector<unsigned char> sidBuffer(length);
        check(GetTokenInformation(token.h, TokenAppContainerSid, sidBuffer.data(),
              length, &returned), "container SID query");
        auto* info = reinterpret_cast<TOKEN_APPCONTAINER_INFORMATION*>(sidBuffer.data());
        check(EqualSid(info->TokenAppContainer, profile.sid), "container SID mismatch");
        requireRestrictedPackageAccess(token.h, profile.sid);
        BOOL inJob = FALSE;
        check(IsProcessInJob(process.h, job.h, &inJob) && inJob, "job membership");
        check(ResumeThread(thread.h) != DWORD(-1), "ResumeThread");
#ifdef OMH_CI_LOADER_TRACE
        traceChildLoader(job.h);
#endif
        const DWORD wait = WaitForSingleObject(process.h, 10000);
        if (wait != WAIT_OBJECT_0 && wait != WAIT_TIMEOUT)
            throw std::runtime_error("Python process wait failed");
        if (wait == WAIT_TIMEOUT) {
            check(TerminateJobObject(job.h, 124), "terminate timed out job");
            check(WaitForSingleObject(process.h, 5000) == WAIT_OBJECT_0, "wait after termination");
            return 124;
        }
        DWORD code = 0;
        check(GetExitCodeProcess(process.h, &code), "GetExitCodeProcess");
        JOBOBJECT_BASIC_ACCOUNTING_INFORMATION usage{};
        check(QueryInformationJobObject(job.h, JobObjectBasicAccountingInformation,
              &usage, sizeof(usage), nullptr), "job accounting");
        if (code != 0 && usage.TotalUserTime.QuadPart >= limits.BasicLimitInformation.PerJobUserTimeLimit.QuadPart)
            return 125;
        if (code != 0)
            std::cerr << "Isolated Python child exit status 0x" << std::hex << code << "\n";
        return code == 0 ? 0 : 1;
    } catch (const std::exception& e) {
        std::cerr << e.what() << "\n";
        return 1;
    }
}
