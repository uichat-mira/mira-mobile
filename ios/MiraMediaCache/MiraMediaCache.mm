#import <Foundation/Foundation.h>
#import <React/RCTBridgeModule.h>

/**
 * 会话图片与附件在 iOS 上由 RN 的网络栈承载：RCTImageLoader / RCTNetworking 使用
 * NSURLSessionConfiguration.defaultSessionConfiguration，响应落在 NSURLCache.sharedURLCache。
 *
 * NSURLCache 不提供"按 URL 过滤"的枚举能力，因此这里统计并清理的是 App 自身的
 * 磁盘网络缓存总量——包含会话图片与附件，也包含其它 HTTP 响应。
 * 清理只是让这些响应下次重新请求，不会删除任何本地业务数据。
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
  resolve(@{
    @"imageBytes" : @(MAX(0, (long long)cache.currentDiskUsage)),
    @"networkBytes" : @0,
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
  resolve(nil);
}

@end
