import { formatMoney } from "../../domain/money";

export type ShareOutcome = "shared" | "downloaded" | "cancelled";

type ShareNavigator = Pick<Navigator, "share" | "canShare">;

export type ShareRequest = {
  blob: Blob;
  filename: string;
  title: string;
  text: string;
  /** Injected in tests; defaults to the browser's `navigator`. */
  nav?: Partial<ShareNavigator>;
  /** Injected in tests; defaults to an anchor download. */
  download?: (blob: Blob, filename: string) => void;
};

/** Save a blob through a temporary link; the object URL is revoked right after the click. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * Share a PDF with the Web Share API when the browser can share files. Otherwise the PDF is downloaded and the caller
 * offers a WhatsApp link. Nothing is sent anywhere by this app: the person picks the destination.
 */
export async function sharePdf(request: ShareRequest): Promise<ShareOutcome> {
  const nav =
    request.nav ?? (typeof navigator === "undefined" ? {} : navigator);
  const file = new File([request.blob], request.filename, {
    type: "application/pdf",
  });
  if (
    typeof nav.share === "function" &&
    typeof nav.canShare === "function" &&
    nav.canShare({ files: [file] })
  ) {
    try {
      await nav.share({
        files: [file],
        title: request.title,
        text: request.text,
      });
      return "shared";
    } catch (error) {
      // Closing the share sheet is not a failure.
      if ((error as { name?: unknown } | null)?.name === "AbortError")
        return "cancelled";
      // Any other failure falls back to a download so the person is never left without the file.
    }
  }
  (request.download ?? downloadBlob)(request.blob, request.filename);
  return "downloaded";
}

/** The short WhatsApp/share text: customer, what is due, and the date. */
export function balanceMessage(input: {
  organization: string;
  customer: string;
  balanceMinor: number;
  currency: string;
  date: string;
}): string {
  const { organization, customer, balanceMinor, currency, date } = input;
  const amount = formatMoney(Math.abs(balanceMinor), currency);
  const owed =
    balanceMinor > 0
      ? `your balance due is ${amount}`
      : balanceMinor < 0
        ? `you have ${amount} credit with us`
        : "your account is settled";
  return `Hello ${customer}, as of ${date} ${owed}. Statement from ${organization} attached.`;
}
