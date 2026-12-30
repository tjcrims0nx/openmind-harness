#ifndef OMH_MACOS_OWNED_ARGV_H
#define OMH_MACOS_OWNED_ARGV_H
#include <stddef.h>
#include <string.h>
enum omh_match { OMH_MATCH=0, OMH_DIFFERENT=1, OMH_UNKNOWN=2 };
/*
 * Darwin KERN_PROCARGS2: int argc, executable path, alignment padding,
 * then argc NUL-terminated argv strings. For LP64 targets XNU aligns the
 * saved executable path area to eight bytes before argv. Apple's kernel
 * strips "executable_path=" (16 bytes) from the reported path, preserving
 * that alignment. See XNU kern_exec.c exec_extract_strings and
 * kern_sysctl.c sysctl_procargsx. Respect only argc and exact boundaries;
 * never scan through the trailing environment or treat empty argv as
 * padding. Unknown layout is a refusal, not an approximate match.
 */
static enum omh_match omh_owned_argv(
 const unsigned char *buf, size_t size, const char *exe,
 const char *script, const char *marker, const char **saved_path)
{
 *saved_path=NULL;
 if(size<sizeof(int)+1)return OMH_UNKNOWN;
 int argc;
 memcpy(&argc,buf,sizeof(argc));
 if(argc<1)return OMH_UNKNOWN;
 if(argc!=2&&argc!=3)return OMH_DIFFERENT;
 const unsigned char *path=buf+sizeof(int), *end=buf+size;
 const unsigned char *stop=memchr(path,0,(size_t)(end-path));
 if(!stop||stop==path||path[0]!='/')return OMH_UNKNOWN;
 size_t path_bytes=(size_t)(stop-path)+1;
 size_t aligned=(path_bytes+7u)&~(size_t)7u;
 if(aligned<path_bytes||aligned>size-sizeof(int))return OMH_UNKNOWN;
 const unsigned char *cursor=path+aligned;
 for(const unsigned char *p=stop+1;p<cursor;++p)if(*p!=0)return OMH_UNKNOWN;
 const char *expected[]={exe,script,marker};
 for(size_t i=0;i<(size_t)argc;++i){
  if(cursor>=end)return OMH_UNKNOWN;
  stop=memchr(cursor,0,(size_t)(end-cursor));
  if(!stop)return OMH_UNKNOWN;
  size_t n=(size_t)(stop-cursor);
  if(n!=strlen(expected[i])||memcmp(cursor,expected[i],n)!=0)return OMH_DIFFERENT;
  cursor=stop+1;
 }
 // A markerless legacy invocation of the exact registered executable and
 // server script is ambiguous, not a proven foreign process.
 if(argc==2)return OMH_UNKNOWN;
 *saved_path=(const char*)path;
 return OMH_MATCH;
}
#endif
