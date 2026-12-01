/**
 * Layout constants for the exported conversation card.
 *
 * The card is laid out in a 540dp design space instead of the app's 360dp
 * phone width, then rasterized at a fixed 1080px width. On 2x devices the
 * native capture already matches the output pixel width; on 3x devices it is
 * downscaled, which keeps text crisp without relying on upscaling a small
 * bitmap. These numbers are shared by the renderer and the height estimator so
 * pagination and the real layout cannot drift apart silently.
 */
export const SHARE_CARD_WIDTH = 540;
export const SHARE_CARD_OUTPUT_WIDTH_PX = 1080;

export const SHARE_CARD_PADDING_X = 42;
export const SHARE_CARD_CONTENT_WIDTH = SHARE_CARD_WIDTH - SHARE_CARD_PADDING_X * 2;

export const SHARE_CARD_USER_MAX_WIDTH = Math.round(SHARE_CARD_CONTENT_WIDTH * 0.84);
export const SHARE_CARD_USER_PADDING_X = 16;
export const SHARE_CARD_USER_PADDING_Y = 12;
export const SHARE_CARD_USER_TEXT_WIDTH =
  SHARE_CARD_USER_MAX_WIDTH - SHARE_CARD_USER_PADDING_X * 2;

export const SHARE_CARD_BODY_FONT_SIZE = 18;
export const SHARE_CARD_BODY_LINE_HEIGHT = 28;
export const SHARE_CARD_CODE_FONT_SIZE = 15;
export const SHARE_CARD_CODE_LINE_HEIGHT = 22;
export const SHARE_CARD_CODE_PADDING = 14;
export const SHARE_CARD_TABLE_CELL_PADDING = 8;
export const SHARE_CARD_CODE_HEADER_HEIGHT = 32;

export const SHARE_CARD_TITLE_FONT_SIZE = 26;
export const SHARE_CARD_TITLE_LINE_HEIGHT = 34;
export const SHARE_CARD_TITLE_MAX_LINES = 2;

export const SHARE_CARD_MESSAGE_GAP = 18;
export const SHARE_CARD_ASSISTANT_LABEL_HEIGHT = 26;
/** Space kept for the "接上页 / 续下页" hint on continued fragments. */
export const SHARE_CARD_CONTINUATION_HINT_HEIGHT = 20;

/**
 * Conservative estimate of everything a page draws outside its messages:
 * header, title, dividers, message padding, footer, and brand bar.
 */
export const SHARE_CARD_PAGE_CHROME_HEIGHT = 330;
/** Estimated page budget. Keeps one bitmap well under platform memory limits. */
export const SHARE_CARD_PAGE_MAX_HEIGHT = 1400;
export const SHARE_CARD_PAGE_CONTENT_HEIGHT =
  SHARE_CARD_PAGE_MAX_HEIGHT - SHARE_CARD_PAGE_CHROME_HEIGHT;

/**
 * A safety guard for unexpected layout growth. The realistic estimate target
 * is SHARE_CARD_PAGE_MAX_HEIGHT; a taller page is rejected instead of letting
 * the bitmap allocation grow without bound.
 */
export const SHARE_CARD_CAPTURE_MAX_HEIGHT = 1750;

/** Hard export limit announced in the share selector before confirming. */
export const SHARE_CARD_MAX_PAGES = 20;
