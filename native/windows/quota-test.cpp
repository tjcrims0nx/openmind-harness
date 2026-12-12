// Acceptance fixture only. OMH distributions do not contain this binary.
#define _WIN32_WINNT 0x0A00
#include <winsock2.h>
#include <windows.h>
#include <string>
#include <cstdio>
#pragma comment(lib,"advapi32.lib")
#pragma comment(lib,"ws2_32.lib")

int wmain(int argc,wchar_t** argv){
 if(argc!=2)return 9;
 std::wstring action(argv[1]);
 if(action==L"identity"){
    HANDLE token;
    if(!OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY,&token))return 1;
    DWORD isContainer=0,bytes=0;
    if(!GetTokenInformation(token,TokenIsAppContainer,&isContainer,sizeof(isContainer),&bytes)||!isContainer)return 2;
    TOKEN_GROUPS caps{};
    if(!GetTokenInformation(token,TokenCapabilities,&caps,sizeof(caps),&bytes)||caps.GroupCount)return 3;
    BOOL inJob=FALSE;
    if(!IsProcessInJob(GetCurrentProcess(),nullptr,&inJob)||!inJob)return 4;
    puts("capability-free container inside job");
    return 0;
 }
 if(action==L"per-job-memory"){
    if(!VirtualAlloc(nullptr,80ull*1024*1024,MEM_RESERVE|MEM_COMMIT,PAGE_READWRITE))return 11;
    if(VirtualAlloc(nullptr,80ull*1024*1024,MEM_RESERVE|MEM_COMMIT,PAGE_READWRITE))return 12;
    puts("second commitment denied");return 0;
 }
 if(action==L"hold"){
    Sleep(4000);
    return 0;
 }
 if(action==L"memory"){
    // Two 80 MiB commitments in different processes exceed the shared
    // 128 MiB per-execution limit, but each fits individually.
    void* memory=VirtualAlloc(nullptr,80ull*1024*1024,MEM_RESERVE|MEM_COMMIT,PAGE_READWRITE);
    if(!memory){puts("commit denied");return 10;}
    puts("commit granted");fflush(stdout);Sleep(3500);return 0;
 }
 if(action.rfind(L"network-",0)==0 || action.rfind(L"control-",0)==0){
    bool control=action.rfind(L"control-",0)==0;
    WSADATA wsa;
    int startup=WSAStartup(MAKEWORD(2,2),&wsa);
    if(startup){
       printf("Winsock initialization refused: %d\n",startup);
       return !control && (startup==WSAEACCES || startup==WSASYSNOTREADY || startup==WSASYSCALLFAILURE)?0:6;
    }
    SOCKET s=socket(AF_INET,SOCK_STREAM,IPPROTO_TCP);
    if(s==INVALID_SOCKET){return !control && WSAGetLastError()==WSAEACCES?0:7;}
    sockaddr_in addr{};addr.sin_family=AF_INET;addr.sin_addr.s_addr=htonl(INADDR_LOOPBACK);
    addr.sin_port=htons(static_cast<u_short>(std::stoi(action.substr(8))));
    if(connect(s,reinterpret_cast<sockaddr*>(&addr),sizeof(addr))==0)return control?0:8;
    return !control && WSAGetLastError()==WSAEACCES?0:7;
 }
 return 9;
}
