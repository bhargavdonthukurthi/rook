/**
 * WhatsApp and SMS messaging URL builders for bills, receipts, and customer statements.
 */

export function cleanPhoneForWhatsApp(phone: string | null | undefined): string {
  if (!phone) return "";
  let cleaned = phone.trim().replace(/[^\d+]/g, "");
  if (cleaned.startsWith("+")) cleaned = cleaned.slice(1);
  // Default 10-digit numbers (common in India) to country code 91
  if (cleaned.length === 10) {
    cleaned = `91${cleaned}`;
  }
  return cleaned;
}

export type SaleShareData = {
  customerName: string;
  customerPhone?: string;
  orgName: string;
  billNumber?: string;
  date: string;
  totalFormatted: string;
  paidFormatted: string;
  balanceFormatted: string;
  outlet?: string;
  vehicle?: string;
  upiId?: string;
};

export function buildSaleWhatsAppMessage(data: SaleShareData): string {
  const lines: string[] = [
    `Dear ${data.customerName || "Customer"},`,
    `Thank you for your business with *${data.orgName}*!`,
    "",
    `🧾 *Bill:* ${data.billNumber || "Sale Bill"}`,
    `📅 *Date:* ${data.date}`,
    `💰 *Total Amount:* ${data.totalFormatted}`,
    `✅ *Paid:* ${data.paidFormatted}`,
    `⏳ *Balance Due:* ${data.balanceFormatted}`,
  ];

  if (data.outlet) lines.push(`📍 *Outlet:* ${data.outlet}`);
  if (data.vehicle) lines.push(`🚚 *Vehicle:* ${data.vehicle}`);
  if (data.upiId && data.balanceFormatted !== "₹0.00" && data.balanceFormatted !== "0.00") {
    lines.push("", `💳 *Pay via UPI ID:* ${data.upiId}`);
  }

  lines.push("", "Thank you!");
  return lines.join("\n");
}

export type StatementShareData = {
  customerName: string;
  customerPhone?: string;
  orgName: string;
  totalInvoiced: string;
  totalPaid: string;
  balanceDue: string;
  upiId?: string;
};

export function buildStatementWhatsAppMessage(data: StatementShareData): string {
  const lines: string[] = [
    `Dear ${data.customerName || "Customer"},`,
    `Account Statement summary from *${data.orgName}*:`,
    "",
    `📋 *Total Billed:* ${data.totalInvoiced}`,
    `💳 *Total Paid:* ${data.totalPaid}`,
    `⚠️ *Outstanding Balance:* ${data.balanceDue}`,
  ];

  const trimmedBal = data.balanceDue.trim();
  const hasZeroBal = /^[₹$€£]?\s*0+(?:\.0+)?$/.test(trimmedBal);
  const isNonInr =
    (/^[$€£]/.test(trimmedBal) || /[A-Z]{3}/.test(trimmedBal)) &&
    !/INR|₹/.test(trimmedBal);
  if (data.upiId && trimmedBal && !hasZeroBal && !isNonInr) {
    lines.push("", `📲 *Pay via UPI ID:* ${data.upiId}`);
  }

  lines.push("", "Please settle the outstanding balance at your convenience. Thank you!");
  return lines.join("\n");
}

export function buildWhatsAppUrl(phone: string | null | undefined, message: string): string {
  const cleaned = cleanPhoneForWhatsApp(phone);
  const encoded = encodeURIComponent(message);
  return cleaned
    ? `https://wa.me/${cleaned}?text=${encoded}`
    : `https://wa.me/?text=${encoded}`;
}
