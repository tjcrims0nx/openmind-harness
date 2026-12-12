// Test-only entry point for executing a fixed test probe inside exactly
// the same container and nested jobs as the production command allowlist.
#include "containment.hpp"
int wmain(int argc,wchar_t** argv){
 try{
    require(argc==5,"fixture arguments");
    require(SUCCEEDED(CoInitializeEx(nullptr,COINIT_MULTITHREADED)),"COM initialization");
    const std::wstring exe=argv[3],mode=argv[4];
    return execute(argv[1],exe,L"\""+exe+L"\" "+mode,std::stoul(argv[2]),15000);
 }catch(const Failure& e){fprintf(stderr,"Containment fixture: %s (%lu)\n",e.what(),e.code);return 125;}
}
