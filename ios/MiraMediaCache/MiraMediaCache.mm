#import <Foundation/Foundation.h>
#import <React/RCTBridgeModule.h>

/**
 * 会话图片与附件在 iOS 上的两层落盘：
 *
 * 1. 远端图片 / 附件：RCTImageLoader / RCTNetworking 使用默认 URLSession 配置，
 *    响应落在 NSURLCache.sharedURLCache。NSURLCache 不提供"按 URL 过滤"的枚举能力，
 *    因此这一层汇报的是 App 磁盘网络缓存总量——含会话媒体，也含其它 HTTP 响应。
 * 2. 本地选图：react-native-image-picker 把选中的图片写到 NSTemporaryDirectory，
 *    文件名是纯 UUID + 图片扩展名（见该库的 getImageFileName）。
 *
 * 清理只删除可安全重建的缓存：网络缓存响应，以及临时目录里符合 UUID 图片命名的文件。
 * 其余临时文件不碰，避免误删其它库正在使用的数据。
 */
@interface MiraMediaCache : NSObject <RCTBridgeModule>
@end

@implementation MiraMediaCache

RCT_EXPORT_MODULE()

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

RCT_REMAP_METHOD(getUsage,
                 getUsageWithResolver:(RCTPromiseResolveBlock)resolve
                 rejecter:(RCTPromiseRejectBlock)reject)
{
  NSURLCache *cache = [NSURLCache sharedURLCache];
  if (cache == nil) {
    reject(@"MEDIA_CACHE_UNAVAILABLE", @"The shared URL cache is unavailable", nil);
    return;
  }

  long long networkBytes = MAX(0, (long long)cache.currentDiskUsage);
  long long pickerBytes = 0;
  for (NSURL *url in [self pickedImageTemporaryURLs]) {
    NSNumber *size = nil;
    [url getResourceValue:&size forKey:NSURLFileSizeKey error:NULL];
    pickerBytes += size.longLongValue;
  }

  resolve(@{
    @"imageBytes" : @(pickerBytes),
    @"networkBytes" : @(networkBytes),
  });
}

RCT_REMAP_METHOD(clear,
                 clearWithResolver:(RCTPromiseResolveBlock)resolve
                 rejecter:(RCTPromiseRejectBlock)reject)
{
  NSURLCache *cache = [NSURLCache sharedURLCache];
  if (cache == nil) {
    reject(@"MEDIA_CACHE_UNAVAILABLE", @"The shared URL cache is unavailable", nil);
    return;
  }
  [cache removeAllCachedResponses];

  NSFileManager *fileManager = [NSFileManager defaultManager];
  NSUInteger failed = 0;
  for (NSURL *url in [self pickedImageTemporaryURLs]) {
    NSError *error = nil;
    if (![fileManager removeItemAtURL:url error:&error]) {
      failed += 1;
    }
  }
  if (failed > 0) {
    reject(@"MEDIA_CACHE_CLEAR_FAILED",
           [NSString stringWithFormat:@"Unable to delete %lu picked image temp file(s)", (unsigned long)failed],
           nil);
    return;
  }
  resolve(nil);
}

/**
 * image-picker 用 `[[NSUUID UUID] UUIDString] + "." + fileType` 命名临时图片，
 * 所以这里只匹配标准 UUID + 图片扩展名的文件；其它临时文件一律不动。
 */
- (NSArray<NSURL *> *)pickedImageTemporaryURLs
{
  static NSSet<NSString *> *imageExtensions;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    imageExtensions = [NSSet setWithArray:@[ @"jpg", @"jpeg", @"png", @"webp", @"gif", @"heic", @"heif" ]];
  });

  NSURL *temporaryDirectory = [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByStandardizingPath]
                                         isDirectory:YES];
  NSArray<NSURL *> *contents =
      [[NSFileManager defaultManager] contentsOfDirectoryAtURL:temporaryDirectory
                                   includingPropertiesForKeys:@[ NSURLFileSizeKey, NSURLIsRegularFileKey ]
                                                      options:NSDirectoryEnumerationSkipsHiddenFiles
                                                        error:NULL];
  if (contents == nil) return @[];

  NSMutableArray<NSURL *> *matched = [NSMutableArray array];
  for (NSURL *url in contents) {
    NSString *extension = url.pathExtension.lowercaseString;
    if (![imageExtensions containsObject:extension]) continue;
    if (![self isUUIDFileName:url.URLByDeletingPathExtension.lastPathComponent]) continue;

    NSNumber *isRegularFile = nil;
    [url getResourceValue:&isRegularFile forKey:NSURLIsRegularFileKey error:NULL];
    if (!isRegularFile.boolValue) continue;

    [matched addObject:url];
  }
  return matched;
}

/** 只接受标准 UUID 字面量，避免把任意同名长度的临时文件当成选图产物。 */
- (BOOL)isUUIDFileName:(NSString *)name
{
  static NSRegularExpression *uuidPattern;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    uuidPattern = [NSRegularExpression
        regularExpressionWithPattern:@"^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$"
                             options:0
                               error:nil];
  });
  if (name.length == 0) return NO;
  NSRange fullRange = NSMakeRange(0, name.length);
  return [uuidPattern numberOfMatchesInString:name options:0 range:fullRange] == 1;
}

@end
