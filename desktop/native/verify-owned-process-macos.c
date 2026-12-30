/*
 * Narrow read-only identity check for OMH's own installer-managed evidence
 * process. It cannot signal, launch, enumerate, alter, or display a process.
 * Exit 0=exact owned process, 1=definite non-match/absent, 2=unknown.
 */
#include "macos-owned-argv.h"
#include <sys/types.h>
#include <sys/sysctl.h>
#include <sys/proc_info.h>
#include <libproc.h>
#include <errno.h>
#include <limits.h>
#include <stdint.h>
#include <stdlib.h>
#include <unistd.h>

static int absolute_path(const char *s){
 return s[0]=='/'&&strlen(s)<PATH_MAX;
}
static int ends_with(const char *s,const char *tail){
 size_t n=strlen(s),t=strlen(tail);
 return n>=t&&strcmp(s+n-t,tail)==0;
}
static int valid_marker(const char *s){
 static const char prefix[]="--omh-evidence-owner=";
 size_t n=sizeof(prefix)-1;
 if(strncmp(s,prefix,n)!=0||strlen(s+n)!=32)return 0;
 for(size_t i=n;i<n+32;++i)
  if(!((s[i]>='0'&&s[i]<='9')||(s[i]>='a'&&s[i]<='f')))return 0;
 return 1;
}
static enum omh_match bsd_identity(pid_t pid, struct proc_bsdinfo *info){
 memset(info,0,sizeof(*info));
 errno=0;
 int bytes=proc_pidinfo(pid,PROC_PIDTBSDINFO,0,info,(int)sizeof(*info));
 if(bytes!=(int)sizeof(*info))return errno==ESRCH?OMH_DIFFERENT:OMH_UNKNOWN;
 if(info->pbi_pid!=(uint32_t)pid)return OMH_UNKNOWN;
 if(info->pbi_uid!=geteuid()||info->pbi_ruid!=getuid()||
    info->pbi_svuid!=geteuid()||(info->pbi_flags&PROC_FLAG_SYSTEM))return OMH_DIFFERENT;
 if(!(info->pbi_flags&PROC_FLAG_LP64)||(info->pbi_flags&PROC_FLAG_INEXIT))return OMH_UNKNOWN;
 return OMH_MATCH;
}
static enum omh_match path_matches(pid_t pid,const char *expected_real){
 char p[PROC_PIDPATHINFO_MAXSIZE]={0}, resolved[PATH_MAX];
 errno=0;
 int n=proc_pidpath(pid,p,(uint32_t)sizeof(p));
 if(n<=0)return errno==ESRCH?OMH_DIFFERENT:OMH_UNKNOWN;
 if((size_t)n>=sizeof(p)||!memchr(p,0,sizeof(p))||!absolute_path(p)||!realpath(p,resolved))
  return OMH_UNKNOWN;
 return strcmp(resolved,expected_real)==0?OMH_MATCH:OMH_DIFFERENT;
}
int main(int argc,char **argv){
 if(argc!=5||getuid()!=geteuid()||getuid()==0)return OMH_UNKNOWN;
 for(const char *p=argv[1];*p;++p)if(*p<'0'||*p>'9')return OMH_UNKNOWN;
 errno=0;char *last=NULL;long val=strtol(argv[1],&last,10);
 if(errno||!last||*last||val<=1||val>INT_MAX||val==(long)getpid()||val==(long)getppid())
  return OMH_UNKNOWN;
 pid_t pid=(pid_t)val;
 const char *exe=argv[2],*script=argv[3],*marker=argv[4];
 if(!absolute_path(exe)||!absolute_path(script)||
    !ends_with(script,"/plugins/omjb-mcp/server.mjs")||!valid_marker(marker))
  return OMH_UNKNOWN;
 char expected_real[PATH_MAX], observed_real[PATH_MAX];
 if(!realpath(exe,expected_real))return OMH_UNKNOWN;
 struct proc_bsdinfo before, after;
 enum omh_match state=bsd_identity(pid,&before);
 if(state!=OMH_MATCH)return state;
 state=path_matches(pid,expected_real);
 if(state!=OMH_MATCH)return state;
 int argmax=0, limit_mib[]={CTL_KERN,KERN_ARGMAX};
 size_t limit_size=sizeof(argmax);
 if(sysctl(limit_mib,2,&argmax,&limit_size,NULL,0)!=0||
    limit_size!=sizeof(argmax)||argmax<4096||argmax>1024*1024)return OMH_UNKNOWN;
 size_t capacity=(size_t)argmax+sizeof(int), n=capacity;
 unsigned char *buf=calloc(1,capacity);
 if(!buf)return OMH_UNKNOWN;
 int mib[]={CTL_KERN,KERN_PROCARGS2,pid};
 const char *saved_path=NULL;
 state=OMH_UNKNOWN;
 if(sysctl(mib,3,buf,&n,NULL,0)==0&&n<=capacity){
  state=omh_owned_argv(buf,n,exe,script,marker,&saved_path);
  if(state==OMH_MATCH){
   if(!saved_path||!absolute_path(saved_path)||!realpath(saved_path,observed_real))state=OMH_UNKNOWN;
   else if(strcmp(observed_real,expected_real)!=0)state=OMH_DIFFERENT;
  }
 }
 // The kernel may include environment bytes after argv. They are never
 // parsed, displayed or persisted; erase the entire reply before freeing.
 volatile unsigned char *wipe=buf;
 for(size_t i=0;i<capacity;++i)wipe[i]=0;
 free(buf);
 if(state!=OMH_MATCH)return state;
 state=bsd_identity(pid,&after);
 if(state!=OMH_MATCH)return state;
 if(before.pbi_start_tvsec!=after.pbi_start_tvsec||
    before.pbi_start_tvusec!=after.pbi_start_tvusec)
  return OMH_UNKNOWN;
 return path_matches(pid,expected_real);
}
