#include "containment.hpp"

static std::wstring quoteArgument(const std::wstring& value) {
    std::wstring result=L"\"";
    size_t slashes=0;
    for (wchar_t ch : value) {
        if (ch==L'\\') { ++slashes; continue; }
        result.append(ch==L'"'?2*slashes+1:slashes,L'\\');
        slashes=0;
        result+=ch;
    }
    result.append(2*slashes,L'\\');
    return result+L"\"";
}
int wmain(int argc, wchar_t** argv) {
    try {
        require(SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32),"system library search");
        require(SUCCEEDED(CoInitializeEx(nullptr, COINIT_MULTITHREADED)), "COM initialization");
        require(argc >= 5 && argc <= 70, "arguments");
        std::wstring tool=argv[4];
        require(tool==L"cmd" || tool==L"sort" || tool==L"findstr", "executable");
        wchar_t system[MAX_PATH];
        UINT len=GetSystemDirectoryW(system,MAX_PATH);
        require(len && len<MAX_PATH,"system directory");
        std::wstring exe=std::wstring(system)+L"\\"+tool+L".exe";
        std::wstring command=quoteArgument(exe);
        if(tool==L"cmd"){
            require(argc==7 && std::wstring(argv[5])==L"/c" && wcslen(argv[6])<=8192,"command arguments");
            command+=L" /D /V:OFF /S /C \""+std::wstring(argv[6])+L"\"";
        }else{
            for(int i=5;i<argc;i++)command+=L" "+quoteArgument(argv[i]);
        }
        return execute(argv[1],exe,command,std::stoul(argv[2]),std::stoul(argv[3]));
    } catch (const Failure& e) {
        fprintf(stderr, "Windows sandbox unavailable (%s, OS error %lu).\n", e.what(), e.code);
        return 125;
    } catch (const std::exception&) {
        fputs("Invalid sandbox invocation.\n", stderr);
        return 125;
    }
}
