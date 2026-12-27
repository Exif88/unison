// Pages in macOS's own WebKit, the engine every iPhone browser runs on. No window to see, never a sound.
// Driven by webkit.mjs: one JSON command per line on stdin, one JSON answer or event per line on stdout.
//
// Silence: every page is muted before it loads anything (_setPageMuted:, the mute button of a Safari tab). WebKit's
// DefaultAudioDestinationNode::render() then does all its work as always and clears the finished block at the very end,
// so nothing about the timing changes. prove-silence.mjs checks it. Microphone and screen are always refused.
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

@interface WKWebView (Private)
- (void)_setPageMuted:(NSUInteger)state;   // 1 = sound
- (NSUInteger)_mediaMutedState;
- (BOOL)_isPlayingAudio;
- (void)_setWindowOcclusionDetectionEnabled:(BOOL)on;
- (pid_t)_webProcessIdentifier;
- (pid_t)_gpuProcessIdentifier;
@end

static BOOL mayUnmute = NO;                // only for the proof, which plays far below hearing

static void say(NSDictionary *d) {
  NSData *json = [NSJSONSerialization dataWithJSONObject:d options:0 error:nil];
  if (!json) json = [@"{\"event\":\"error\",\"text\":\"answer is not JSON\"}" dataUsingEncoding:NSUTF8StringEncoding];
  fwrite(json.bytes, 1, json.length, stdout);
  fputc('\n', stdout);
  fflush(stdout);
}

// What the page says and what goes wrong in it. Runs before anything of the page does.
static NSString *const kWatch =
  @"(() => {"
  "const post = (type, text) => webkit.messageHandlers.lab.postMessage({ type, text: String(text).slice(0, 4000) });"
  "const show = v => { if (v instanceof Error) return v.stack ? v + '\\n' + v.stack : String(v);"
  "  if (typeof v === 'object' && v) { try { return JSON.stringify(v); } catch {} } return String(v); };"
  "for (const k of ['log', 'info', 'warn', 'error', 'debug']) { const old = console[k];"
  "  console[k] = (...a) => { post(k, a.map(show).join(' ')); old.apply(console, a); }; }"
  "addEventListener('error', e => { const t = e.target;"
  "  if (t && t !== window && (t.src || t.href)) post('load error', t.src || t.href);"
  "  else post('page error', e.message + ' @ ' + e.filename + ':' + e.lineno + ':' + e.colno + '\\n' + (e.error?.stack || '')); }, true);"
  "addEventListener('unhandledrejection', e => post('unhandled rejection', show(e.reason)));"
  "})();";

@interface Page : NSObject <WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler>
@property NSString *name;
@property NSWindow *window;
@property WKWebView *view;
@property NSNumber *loading;               // id of the goto that waits for its page
@end

@implementation Page

- (instancetype)initWithName:(NSString *)name size:(NSSize)size gesture:(BOOL)gesture agent:(NSString *)agent {
  self = [super init];
  _name = name;
  WKWebViewConfiguration *c = [WKWebViewConfiguration new];
  c.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
  c.mediaTypesRequiringUserActionForPlayback = gesture ? WKAudiovisualMediaTypeAll : WKAudiovisualMediaTypeNone;
  c.applicationNameForUserAgent = @"Version/26.6 Safari/605.1.15";
  [c.userContentController addScriptMessageHandler:self name:@"lab"];
  [self add:kWatch to:c.userContentController];

  // Far outside every screen, without a frame, never in front of anything and never the active window.
  NSRect box = NSMakeRect(-30000, -30000, size.width, size.height);
  _window = [[NSWindow alloc] initWithContentRect:box styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
  _window.releasedWhenClosed = NO;
  _window.ignoresMouseEvents = YES;
  _window.excludedFromWindowsMenu = YES;
  _window.collectionBehavior = NSWindowCollectionBehaviorStationary | NSWindowCollectionBehaviorIgnoresCycle | NSWindowCollectionBehaviorTransient;
  _view = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, size.width, size.height) configuration:c];
  if (agent) _view.customUserAgent = agent;
  _view.navigationDelegate = self;
  _view.UIDelegate = self;
  [_view _setPageMuted:1];
  [_view _setWindowOcclusionDetectionEnabled:NO]; // otherwise a page nobody can see counts as hidden and is slowed down
  _window.contentView = _view;
  [_window orderBack:nil];
  return self;
}

- (void)add:(NSString *)js to:(WKUserContentController *)c {
  [c addUserScript:[[WKUserScript alloc] initWithSource:js injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
}

- (void)userContentController:(WKUserContentController *)c didReceiveScriptMessage:(WKScriptMessage *)m {
  NSDictionary *b = [m.body isKindOfClass:NSDictionary.class] ? m.body : @{};
  say(@{ @"event": @"console", @"page": _name, @"type": b[@"type"] ?: @"?", @"text": b[@"text"] ?: @"" });
}

- (void)loaded:(NSString *)error {
  if (!_loading) { if (error) say(@{ @"event": @"console", @"page": _name, @"type": @"load error", @"text": error }); return; }
  say(error ? @{ @"id": _loading, @"error": error } : @{ @"id": _loading, @"value": @(YES) });
  _loading = nil;
}
- (void)webView:(WKWebView *)v didFinishNavigation:(WKNavigation *)n { [self loaded:nil]; }
- (void)webView:(WKWebView *)v didFailNavigation:(WKNavigation *)n withError:(NSError *)e { [self loaded:e.localizedDescription]; }
- (void)webView:(WKWebView *)v didFailProvisionalNavigation:(WKNavigation *)n withError:(NSError *)e { [self loaded:e.localizedDescription]; }
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)v { say(@{ @"event": @"crash", @"page": _name }); }

- (void)webView:(WKWebView *)v requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)o initiatedByFrame:(WKFrameInfo *)f
           type:(WKMediaCaptureType)t decisionHandler:(void (^)(WKPermissionDecision))decide {
  decide(WKPermissionDecisionDeny);
}
- (void)_webView:(WKWebView *)v requestDisplayCapturePermissionForOrigin:(WKSecurityOrigin *)o initiatedByFrame:(WKFrameInfo *)f
 withSystemAudio:(BOOL)a decisionHandler:(void (^)(NSInteger))decide {
  decide(0); // 0 = deny
}
// What WebKit itself writes to the console (blocked requests, refused playback): the script above cannot see it.
- (void)_webView:(WKWebView *)v didReceiveConsoleLogForTesting:(NSString *)log {
  say(@{ @"event": @"console", @"page": _name, @"type": @"webkit", @"text": log ?: @"" });
}
@end

@interface Lab : NSObject
@property NSMutableDictionary<NSString *, Page *> *pages;
@end

@implementation Lab

- (void)run:(NSDictionary *)m {
  NSNumber *no = m[@"id"] ?: @0;
  NSString *cmd = m[@"cmd"], *name = m[@"page"] ?: @"";
  void (^fail)(NSString *) = ^(NSString *why) { say(@{ @"id": no, @"error": why ?: @"failed" }); };
  void (^ok)(id) = ^(id value) { say(@{ @"id": no, @"value": value ?: NSNull.null }); };

  if ([cmd isEqual:@"open"]) {
    NSSize size = NSMakeSize([m[@"width"] doubleValue] ?: 1440, [m[@"height"] doubleValue] ?: 900);
    _pages[name] = [[Page alloc] initWithName:name size:size gesture:[m[@"gesture"] boolValue] agent:m[@"agent"]];
    return ok(@YES);
  }
  Page *p = _pages[name];
  if (!p) return fail([@"no page " stringByAppendingString:name]);
  WKWebView *v = p.view;

  if ([cmd isEqual:@"before"]) {
    [p add:m[@"js"] to:v.configuration.userContentController];
    ok(@YES);
  } else if ([cmd isEqual:@"goto"] || [cmd isEqual:@"reload"]) {
    if (!(v._mediaMutedState & 1) && !mayUnmute) return fail(@"not muted, refusing to load anything");
    p.loading = no;
    if ([cmd isEqual:@"reload"]) [v reload];
    else [v loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:m[@"url"]]]];
  } else if ([cmd isEqual:@"eval"]) {
    [v callAsyncJavaScript:m[@"js"] arguments:nil inFrame:nil inContentWorld:WKContentWorld.pageWorld
         completionHandler:^(id value, NSError *e) {
      if (!e) return ok(value);
      fail([NSString stringWithFormat:@"%@ (line %@)", e.userInfo[@"WKJavaScriptExceptionMessage"] ?: e.localizedDescription, e.userInfo[@"WKJavaScriptExceptionLineNumber"] ?: @"?"]);
    }];
  } else if ([cmd isEqual:@"state"]) {
    ok(@{ @"muted": @((v._mediaMutedState & 1) != 0), @"playing": @(v._isPlayingAudio),
          @"web": @(v._webProcessIdentifier), @"gpu": @(v._gpuProcessIdentifier), @"ui": @(getpid()) });
  } else if ([cmd isEqual:@"unmute"]) {
    if (!mayUnmute) return fail(@"only prove-silence.mjs may do that");
    [v _setPageMuted:0];
    ok(@YES);
  } else if ([cmd isEqual:@"mute"]) {
    [v _setPageMuted:1];
    ok(@YES);
  } else if ([cmd isEqual:@"click"]) {
    // A real click as far as the page can tell, sent to this window only: the mouse on the screen stays where it is.
    NSPoint at = NSMakePoint([m[@"x"] doubleValue], v.bounds.size.height - [m[@"y"] doubleValue]);
    for (NSNumber *type in @[@(NSEventTypeLeftMouseDown), @(NSEventTypeLeftMouseUp)]) {
      NSEvent *e = [NSEvent mouseEventWithType:type.unsignedIntegerValue location:at modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime
                                  windowNumber:p.window.windowNumber context:nil eventNumber:0 clickCount:1 pressure:1];
      if (type.unsignedIntegerValue == NSEventTypeLeftMouseDown) [v mouseDown:e]; else [v mouseUp:e];
    }
    ok(@YES);
  } else if ([cmd isEqual:@"shot"]) {
    [v takeSnapshotWithConfiguration:nil completionHandler:^(NSImage *image, NSError *e) {
      if (!image) return fail(e.localizedDescription);
      NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithData:image.TIFFRepresentation];
      BOOL done = [[rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:m[@"path"] atomically:YES];
      if (done) ok(@YES); else fail(@"cannot write the picture");
    }];
  } else if ([cmd isEqual:@"close"]) {
    [v.configuration.userContentController removeAllScriptMessageHandlers];
    [p.window orderOut:nil];
    p.window.contentView = nil;
    [_pages removeObjectForKey:name];
    ok(@YES);
  } else fail([@"unknown command " stringByAppendingString:cmd ?: @""]);
}
@end

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    for (int i = 1; i < argc; i++) if (!strcmp(argv[i], "--proof")) mayUnmute = YES;
    for (NSString *s in @[@"_setPageMuted:", @"_mediaMutedState", @"_isPlayingAudio", @"_setWindowOcclusionDetectionEnabled:"]) {
      if ([WKWebView instancesRespondToSelector:NSSelectorFromString(s)]) continue;
      say(@{ @"event": @"fatal", @"text": [NSString stringWithFormat:@"this WebKit has no %@, so silence is not certain", s] });
      return 1;
    }
    [NSApplication sharedApplication];
    NSApp.activationPolicy = NSApplicationActivationPolicyProhibited; // no Dock icon, never takes the focus
    id awake = [NSProcessInfo.processInfo beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep | NSActivityLatencyCritical
                                                            reason:@"measuring sound"]; // no App Nap
    Lab *lab = [Lab new];
    lab.pages = [NSMutableDictionary new];

    __block NSMutableData *rest = [NSMutableData new];
    NSFileHandle *in = NSFileHandle.fileHandleWithStandardInput;
    in.readabilityHandler = ^(NSFileHandle *h) {
      NSData *d = h.availableData;
      if (!d.length) exit(0); // whoever started this is gone
      [rest appendData:d];
      for (;;) {
        NSRange nl = [rest rangeOfData:[NSData dataWithBytes:"\n" length:1] options:0 range:NSMakeRange(0, rest.length)];
        if (nl.location == NSNotFound) return;
        NSData *line = [rest subdataWithRange:NSMakeRange(0, nl.location)];
        [rest replaceBytesInRange:NSMakeRange(0, nl.location + 1) withBytes:NULL length:0];
        NSDictionary *m = [NSJSONSerialization JSONObjectWithData:line options:0 error:nil];
        if ([m isKindOfClass:NSDictionary.class]) dispatch_async(dispatch_get_main_queue(), ^{ [lab run:m]; });
      }
    };
    say(@{ @"event": @"ready", @"webkit": [NSBundle bundleForClass:WKWebView.class].infoDictionary[@"CFBundleVersion"] ?: @"?" });
    [NSApp run];
    (void)awake;
  }
  return 0;
}
