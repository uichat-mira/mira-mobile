#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>
#import <React/RCTBridgeModule.h>
#import <React/RCTUtils.h>

@interface MiraImageShare : NSObject <RCTBridgeModule>
@end

@implementation MiraImageShare

RCT_EXPORT_MODULE(MiraImageShare)

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

RCT_EXPORT_METHOD(shareImages:(NSArray<NSString *> *)fileUris
                  title:(NSString *)title
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  if (fileUris.count == 0) {
    reject(@"IMAGE_SHARE_EMPTY", @"No share images were provided", nil);
    return;
  }

  NSMutableArray<NSURL *> *urls = [NSMutableArray arrayWithCapacity:fileUris.count];
  NSFileManager *fileManager = [NSFileManager defaultManager];
  for (id value in fileUris) {
    if (![value isKindOfClass:[NSString class]]) {
      reject(@"IMAGE_SHARE_FILE_MISSING", @"Share image URI is invalid", nil);
      return;
    }
    NSString *fileUri = [(NSString *)value
      stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if (fileUri.length == 0) {
      reject(@"IMAGE_SHARE_FILE_MISSING", @"Share image URI is empty", nil);
      return;
    }
    NSURL *url = [fileUri.lowercaseString hasPrefix:@"file://"]
      ? [NSURL URLWithString:fileUri]
      : [NSURL fileURLWithPath:fileUri];
    BOOL isDirectory = NO;
    if (url == nil ||
        ![fileManager fileExistsAtPath:url.path isDirectory:&isDirectory] ||
        isDirectory) {
      reject(@"IMAGE_SHARE_FILE_MISSING", @"Share image file is missing", nil);
      return;
    }
    [urls addObject:url];
  }

  dispatch_async(dispatch_get_main_queue(), ^{
    UIViewController *presenter = RCTPresentedViewController();
    if (presenter == nil) {
      reject(@"IMAGE_SHARE_PRESENTER_UNAVAILABLE", @"Unable to present the share sheet", nil);
      return;
    }

    UIActivityViewController *controller =
      [[UIActivityViewController alloc] initWithActivityItems:urls
                                        applicationActivities:nil];
    controller.popoverPresentationController.sourceView = presenter.view;
    controller.popoverPresentationController.sourceRect = CGRectMake(
      presenter.view.bounds.size.width / 2,
      presenter.view.bounds.size.height / 2,
      1,
      1
    );
    controller.completionWithItemsHandler =
      ^(UIActivityType activityType, BOOL completed, NSArray *returnedItems, NSError *error) {
        if (error != nil) {
          reject(@"IMAGE_SHARE_FAILED", @"Unable to share Mira images", error);
          return;
        }
        resolve(nil);
      };
    [presenter presentViewController:controller animated:YES completion:nil];
  });
}

@end
