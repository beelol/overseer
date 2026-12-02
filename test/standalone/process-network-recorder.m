// Lifetime TCP/UDP destination recorder for one test's process trees (macOS, no privileges).
//
// Process lineage is event-driven: every tracked process gets a kernel EVFILT_PROC source
// (fork/exec/exit), and on each fork its children are listed at once, so helpers that live
// for milliseconds are still seen. Sockets come from the kernel's network-statistics channel
// (the one nettop uses): it announces every TCP/UDP socket and sends a final description when
// a socket closes, so short-lived connections are not lost between samples.
//
// Only sockets whose owning or delegating process (by unique process id) belongs to a tracked
// tree are written. Nothing about any other process is recorded. Metadata only: no payloads.
//
// stdin:  "track <pid>" adds a root and its descendants; "stop" (or EOF) flushes and exits.
// stdout: one JSON object per line.
#import <Foundation/Foundation.h>
#include <libproc.h>
#include <sys/proc_info.h>
#include <sys/sysctl.h>
#include <arpa/inet.h>
#include <net/if.h>
#include <mach/mach_time.h>

// Not in the public SDK headers; layout from XNU's sys/proc_info.h.
#define PROC_PIDUNIQIDENTIFIERINFO 17
struct proc_uniqidentifierinfo { uint8_t p_uuid[16]; uint64_t p_uniqueid; uint64_t p_puniqueid; int32_t p_idversion; int32_t p_orig_ppidversion; uint64_t p_reserve2; uint64_t p_reserve3; };

typedef void *NStatManagerRef;
typedef void *NStatSourceRef;
extern NStatManagerRef NStatManagerCreate(CFAllocatorRef, dispatch_queue_t, void (^)(NStatSourceRef, void *));
extern int NStatManagerSetFlags(NStatManagerRef, int);
extern int NStatManagerAddAllTCPWithFilter(NStatManagerRef, int, int);
extern int NStatManagerAddAllUDPWithFilter(NStatManagerRef, int, int);
extern void NStatManagerQueryAllSourcesDescriptions(NStatManagerRef, void (^)(void));
extern void NStatManagerDestroy(NStatManagerRef);
extern void NStatSourceSetDescriptionBlock(NStatSourceRef, void (^)(NSDictionary *));
extern void NStatSourceSetRemovedBlock(NStatSourceRef, void (^)(void));
extern void NStatSourceQueryDescription(NStatSourceRef);
extern CFStringRef kNStatSrcKeyPID, kNStatSrcKeyUPID, kNStatSrcKeyEPID, kNStatSrcKeyEUPID, kNStatSrcKeyProcessName,
  kNStatSrcKeyProvider, kNStatSrcKeyLocal, kNStatSrcKeyRemote, kNStatSrcKeyTCPState, kNStatSrcKeyInterface,
  kNStatSrcKeyRxBytes, kNStatSrcKeyTxBytes;

static dispatch_queue_t queue;
static uint64_t began;
static NSMutableDictionary<NSNumber *, NSNumber *> *trackedPid;   // pid -> unique id
static NSMutableSet<NSNumber *> *trackedUnique;                     // unique ids, never removed
static NSMutableDictionary<NSNumber *, dispatch_source_t> *watchers;
static NSMutableSet<NSString *> *emitted;
static unsigned long sourcesSeen = 0, descriptionsSeen = 0, trackedDescriptions = 0, lineageErrors = 0;
static NStatManagerRef manager;
static BOOL stopping = NO;

static double nowMs(void) {
  static mach_timebase_info_data_t tb; if (!tb.denom) mach_timebase_info(&tb);
  return (double)(mach_absolute_time() - began) * tb.numer / tb.denom / 1e6;
}
static void emit(NSDictionary *object) {
  NSMutableDictionary *o = [object mutableCopy]; o[@"ms"] = @(round(nowMs() * 10) / 10);
  NSData *d = [NSJSONSerialization dataWithJSONObject:o options:NSJSONWritingSortedKeys error:nil];
  if (!d) return;
  fwrite(d.bytes, 1, d.length, stdout); fputc('\n', stdout); fflush(stdout);
}
static uint64_t uniqueId(pid_t pid) {
  struct proc_uniqidentifierinfo info;
  memset(&info, 0, sizeof info);
  if (proc_pidinfo(pid, PROC_PIDUNIQIDENTIFIERINFO, 0, &info, sizeof info) < (int)(sizeof info.p_uuid + 2 * sizeof(uint64_t))) return 0;
  return info.p_uniqueid;
}
static pid_t parentOf(pid_t pid) {
  struct proc_bsdshortinfo info;
  if (proc_pidinfo(pid, PROC_PIDT_SHORTBSDINFO, 0, &info, sizeof info) != sizeof info) return -1;
  return (pid_t)info.pbsi_ppid;
}
static NSString *pathOf(pid_t pid) {
  char buf[PROC_PIDPATHINFO_MAXSIZE]; return proc_pidpath(pid, buf, sizeof buf) > 0 ? @(buf) : @"";
}
// argv only (KERN_PROCARGS2 also carries the environment, which is never read).
static NSArray *argvOf(pid_t pid) {
  int mib[3] = {CTL_KERN, KERN_PROCARGS2, pid}; size_t size = 0;
  if (sysctl(mib, 3, NULL, &size, NULL, 0) != 0 || size < sizeof(int)) return @[];
  char *buf = malloc(size); if (!buf) return @[];
  NSMutableArray *args = [NSMutableArray array];
  if (sysctl(mib, 3, buf, &size, NULL, 0) == 0) {
    int argc; memcpy(&argc, buf, sizeof argc); char *p = buf + sizeof argc, *end = buf + size;
    while (p < end && *p) p++;            // executable path
    while (p < end && !*p) p++;           // padding
    for (int i = 0; i < argc && p < end && args.count < 64; i++) {
      size_t n = strnlen(p, end - p); NSString *s = [[NSString alloc] initWithBytes:p length:MIN(n, 4096) encoding:NSUTF8StringEncoding];
      [args addObject:s ?: @""]; p += n + 1;
    }
  }
  free(buf); return args;
}

static void track(pid_t pid, NSString *via, pid_t parent);
static void listChildren(pid_t pid) {
  int capacity = 256; pid_t *kids = calloc(capacity, sizeof(pid_t));
  int n = proc_listchildpids(pid, kids, capacity * sizeof(pid_t));
  if (n < 0) { lineageErrors++; n = 0; }
  // proc_listchildpids returns a count of pids on current macOS.
  for (int i = 0; i < n && i < capacity; i++) if (kids[i] > 0) track(kids[i], @"child", pid);
  free(kids);
}
static void track(pid_t pid, NSString *via, pid_t parent) {
  if (pid <= 1 || pid == getpid()) return;
  uint64_t u = uniqueId(pid);
  if (!u) { if ([via isEqualToString:@"root"]) emit(@{@"event": @"track-failed", @"pid": @(pid)}); return; }
  NSNumber *known = trackedPid[@(pid)];
  if (known && known.unsignedLongLongValue == u) return;
  trackedPid[@(pid)] = @(u); [trackedUnique addObject:@(u)];
  dispatch_source_t w = dispatch_source_create(DISPATCH_SOURCE_TYPE_PROC, pid, DISPATCH_PROC_FORK | DISPATCH_PROC_EXEC | DISPATCH_PROC_EXIT, queue);
  watchers[@(pid)] = w;
  dispatch_source_set_event_handler(w, ^{
    unsigned long flags = dispatch_source_get_data(w);
    if (flags & DISPATCH_PROC_EXEC) emit(@{@"event": @"exec", @"pid": @(pid), @"upid": @(u), @"path": pathOf(pid), @"argv": argvOf(pid)});
    if (flags & DISPATCH_PROC_FORK) listChildren(pid);
    if (flags & DISPATCH_PROC_EXIT) { emit(@{@"event": @"exit", @"pid": @(pid), @"upid": @(u)}); dispatch_source_cancel(w); [watchers removeObjectForKey:@(pid)]; }
  });
  dispatch_resume(w);
  emit(@{@"event": @"process", @"via": via, @"pid": @(pid), @"ppid": @(parent > 0 ? parent : parentOf(pid)), @"upid": @(u), @"path": pathOf(pid), @"argv": argvOf(pid)});
  // After the watcher exists, anything forked earlier is still a listed child.
  listChildren(pid);
}

static NSString *address(id value) {
  if (![value isKindOfClass:[NSData class]]) return @"";
  const struct sockaddr *sa = [(NSData *)value bytes]; char host[INET6_ADDRSTRLEN] = "";
  if ([(NSData *)value length] >= sizeof(struct sockaddr_in) && sa->sa_family == AF_INET) {
    const struct sockaddr_in *in = (const void *)sa; inet_ntop(AF_INET, &in->sin_addr, host, sizeof host);
    return [NSString stringWithFormat:@"%s:%u", host, ntohs(in->sin_port)];
  }
  if ([(NSData *)value length] >= sizeof(struct sockaddr_in6) && sa->sa_family == AF_INET6) {
    const struct sockaddr_in6 *in = (const void *)sa; inet_ntop(AF_INET6, &in->sin6_addr, host, sizeof host);
    return [NSString stringWithFormat:@"[%s]:%u", host, ntohs(in->sin6_port)];
  }
  return @"";
}
static BOOL belongs(NSDictionary *d) {
  NSNumber *u = d[(__bridge NSString *)kNStatSrcKeyUPID], *eu = d[(__bridge NSString *)kNStatSrcKeyEUPID];
  if ((u && [trackedUnique containsObject:u]) || (eu && [trackedUnique containsObject:eu])) return YES;
  // A process not yet seen through fork events: accept it only if it is still alive and its
  // actual ancestry reaches a tracked process with the same unique id.
  pid_t pid = [d[(__bridge NSString *)kNStatSrcKeyPID] intValue];
  if (pid <= 1 || !u || uniqueId(pid) != u.unsignedLongLongValue) return NO;
  for (pid_t p = parentOf(pid), depth = 0; p > 1 && depth < 64; p = parentOf(p), depth++) {
    NSNumber *t = trackedPid[@(p)];
    if (t && t.unsignedLongLongValue == uniqueId(p)) { track(pid, @"socket-ancestry", -1); return YES; }
  }
  return NO;
}
static void describe(NSDictionary *d, NSNumber *source) {
  descriptionsSeen++;
  if (!belongs(d)) return;
  trackedDescriptions++;
  NSString *remote = address(d[(__bridge NSString *)kNStatSrcKeyRemote]), *local = address(d[(__bridge NSString *)kNStatSrcKeyLocal]);
  NSString *provider = [d[(__bridge NSString *)kNStatSrcKeyProvider] description] ?: @"";
  NSString *state = [d[(__bridge NSString *)kNStatSrcKeyTCPState] description] ?: @"";
  NSString *key = [NSString stringWithFormat:@"%@|%@|%@|%@|%@", source, provider, local, remote, state];
  if ([emitted containsObject:key]) return;
  [emitted addObject:key];
  char ifname[IF_NAMESIZE] = ""; unsigned index = [d[(__bridge NSString *)kNStatSrcKeyInterface] unsignedIntValue];
  if (index) if_indextoname(index, ifname);
  emit(@{@"event": @"socket", @"source": source, @"provider": provider, @"ifname": @(ifname),
         @"pid": d[(__bridge NSString *)kNStatSrcKeyPID] ?: @0, @"upid": d[(__bridge NSString *)kNStatSrcKeyUPID] ?: @0,
         @"epid": d[(__bridge NSString *)kNStatSrcKeyEPID] ?: @0, @"eupid": d[(__bridge NSString *)kNStatSrcKeyEUPID] ?: @0,
         @"processName": d[(__bridge NSString *)kNStatSrcKeyProcessName] ?: @"", @"local": local, @"remote": remote,
         @"state": state, @"interface": [d[(__bridge NSString *)kNStatSrcKeyInterface] description] ?: @"",
         @"rxBytes": d[(__bridge NSString *)kNStatSrcKeyRxBytes] ?: @0, @"txBytes": d[(__bridge NSString *)kNStatSrcKeyTxBytes] ?: @0});
}

static void finish(void) {
  if (stopping) return; stopping = YES;
  NStatManagerQueryAllSourcesDescriptions(manager, ^{
    dispatch_async(queue, ^{
      emit(@{@"event": @"stopped", @"sourcesSeen": @(sourcesSeen), @"descriptionsSeen": @(descriptionsSeen),
             @"trackedDescriptions": @(trackedDescriptions), @"trackedProcesses": @(trackedUnique.count), @"lineageErrors": @(lineageErrors)});
      exit(0);
    });
  });
}

int main(void) {
  @autoreleasepool {
    began = mach_absolute_time();
    queue = dispatch_queue_create("overseer.process-network", DISPATCH_QUEUE_SERIAL);
    trackedPid = [NSMutableDictionary dictionary]; trackedUnique = [NSMutableSet set];
    watchers = [NSMutableDictionary dictionary]; emitted = [NSMutableSet set];
    __block unsigned long nextSource = 0;
    dispatch_sync(queue, ^{
      manager = NStatManagerCreate(kCFAllocatorDefault, queue, ^(NStatSourceRef src, void *unused) {
        sourcesSeen++; NSNumber *id = @(++nextSource);
        // The kernel also sends a last description when a socket closes.
        NStatSourceSetDescriptionBlock(src, ^(NSDictionary *d) { describe(d, id); });
        NStatSourceSetRemovedBlock(src, ^{});
        NStatSourceQueryDescription(src);
      });
    });
    if (!manager) { emit(@{@"event": @"error", @"message": @"network statistics manager unavailable"}); return 2; }
    NStatManagerSetFlags(manager, 0);
    NStatManagerAddAllTCPWithFilter(manager, 0, 0);
    NStatManagerAddAllUDPWithFilter(manager, 0, 0);
    // Long-lived sockets change after creation (connect); re-describe them periodically.
    // Short-lived ones are also described by the kernel when they close.
    dispatch_source_t poll = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, queue);
    dispatch_source_set_timer(poll, dispatch_time(DISPATCH_TIME_NOW, 0), 250 * NSEC_PER_MSEC, 20 * NSEC_PER_MSEC);
    dispatch_source_set_event_handler(poll, ^{ if (!stopping) NStatManagerQueryAllSourcesDescriptions(manager, ^{}); });
    dispatch_resume(poll);
    __block NSMutableString *pending = [NSMutableString string];
    dispatch_source_t in = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, STDIN_FILENO, 0, queue);
    dispatch_source_set_event_handler(in, ^{
      char buf[4096]; ssize_t n = read(STDIN_FILENO, buf, sizeof buf);
      if (n <= 0) { dispatch_source_cancel(in); finish(); return; }
      [pending appendString:[[NSString alloc] initWithBytes:buf length:n encoding:NSUTF8StringEncoding] ?: @""];
      NSRange r;
      while ((r = [pending rangeOfString:@"\n"]).location != NSNotFound) {
        NSString *line = [pending substringToIndex:r.location]; [pending deleteCharactersInRange:NSMakeRange(0, r.location + 1)];
        if ([line hasPrefix:@"track "]) { pid_t pid = [[line substringFromIndex:6] intValue]; track(pid, @"root", -1); emit(@{@"event": @"tracked", @"pid": @(pid), @"ok": @(trackedPid[@(pid)] != nil)}); }
        else if ([line isEqualToString:@"stop"]) finish();
      }
    });
    dispatch_resume(in);
    dispatch_async(queue, ^{ emit(@{@"event": @"ready", @"pid": @(getpid())}); });
    dispatch_main();
  }
}
