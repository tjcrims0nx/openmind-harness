/* Synthetic kernel-reply layout tests. The native helper is not executed. */
#include "macos-owned-argv.h"
#include <assert.h>
#include <stdio.h>
static const char *exe="/private/tmp/OpenMind Harness.app/Contents/MacOS/OpenMind Harness";
static const char *script="/private/tmp/space dir/plugins/omjb-mcp/server.mjs";
static const char *marker="--omh-evidence-owner=0123456789abcdef0123456789abcdef";
static size_t add(unsigned char *b,size_t pos,const char *s){
 size_t n=strlen(s)+1; memcpy(b+pos,s,n); return pos+n;
}
static size_t fixture(unsigned char *b, const char *a0,const char *a1,const char *a2,int argc){
 memset(b,0,2048);memcpy(b,&argc,sizeof(argc));
 size_t p=add(b,sizeof(argc),exe);
 while((p-sizeof(argc))%8)++p;
 p=add(b,p,a0);p=add(b,p,a1);p=add(b,p,a2);return p;
}
static enum omh_match check(unsigned char *b,size_t n){
 const char *path=NULL;
 enum omh_match r=omh_owned_argv(b,n,exe,script,marker,&path);
 if(r==OMH_MATCH)assert(path&&strcmp(path,exe)==0);
 else assert(path==NULL);
 return r;
}
int main(void){
 unsigned char b[2048];size_t n=fixture(b,exe,script,marker,3);
 assert(check(b,n)==OMH_MATCH);
 size_t padded=add(b,n,"SYNTHETIC_ENV_NOT_AN_ARGUMENT=fixture");
 assert(check(b,padded)==OMH_MATCH);
 assert(check(b,n-1)==OMH_UNKNOWN);
 n=fixture(b,exe,script,"--omh-evidence-owner=ffffffffffffffffffffffffffffffff",3);
 assert(check(b,n)==OMH_DIFFERENT);
 n=fixture(b,exe,script,marker,4);assert(check(b,add(b,n,"extra"))==OMH_DIFFERENT);
 n=fixture(b,"",exe,script,3);
 assert(check(b,add(b,n,marker))==OMH_DIFFERENT); /* empty argv[0] cannot shift into environment */
 n=fixture(b,exe,"",marker,3);assert(check(b,n)==OMH_DIFFERENT);
 n=fixture(b,script,exe,marker,3);assert(check(b,n)==OMH_DIFFERENT);
 n=fixture(b,exe,script,marker,3);assert(check(b,sizeof(int))==OMH_UNKNOWN);
 n=fixture(b,exe,script,marker,3);b[sizeof(int)]='x';assert(check(b,n)==OMH_UNKNOWN);
 n=fixture(b,exe,script,marker,3);
 size_t path_end=sizeof(int)+strlen(exe)+1;
 if((path_end-sizeof(int))%8){b[path_end]=1;assert(check(b,n)==OMH_UNKNOWN);}
 else {int a=-1;memcpy(b,&a,sizeof(a));assert(check(b,n)==OMH_UNKNOWN);}
 n=fixture(b,exe,script,marker,2);assert(check(b,n)==OMH_UNKNOWN);
 n=fixture(b,exe,"/private/tmp/not-the-service.mjs",marker,2);assert(check(b,n)==OMH_DIFFERENT);
 puts("PASS: 13 synthetic LP64 argv-boundary checks (not macOS process execution)");
}
