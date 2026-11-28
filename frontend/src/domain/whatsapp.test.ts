import { describe, it, expect } from "vitest";
import {
  cleanPhoneForWhatsApp,
  buildSaleWhatsAppMessage,
  buildStatementWhatsAppMessage,
  buildWhatsAppUrl,
} from "./whatsapp";

describe("whatsapp domain", () => {
  it("cleans phone numbers and defaults 10-digit Indian numbers to country code 91", () => {
    expect(cleanPhoneForWhatsApp("")).toBe("");
    expect(cleanPhoneForWhatsApp(null)).toBe("");
    expect(cleanPhoneForWhatsApp("9876543210")).toBe("919876543210");
    expect(cleanPhoneForWhatsApp("+91 98765 43210")).toBe("919876543210");
    expect(cleanPhoneForWhatsApp("+1 (555) 019-2834")).toBe("15550192834");
  });

  it("builds formatted sale WhatsApp message with outlet, vehicle, and UPI VPA", () => {
    const msg = buildSaleWhatsAppMessage({
      customerName: "Ramesh Kumar",
      orgName: "Manjunatha Aqua Traders",
      billNumber: "INV-2026-0042",
      date: "14/11/2026",
      totalFormatted: "₹5,400.00",
      paidFormatted: "₹2,000.00",
      balanceFormatted: "₹3,400.00",
      outlet: "Main Store",
      vehicle: "Tata Ace (KA-05-1234)",
      upiId: "manjunatha@icici",
    });

    expect(msg).toContain("Dear Ramesh Kumar,");
    expect(msg).toContain("Manjunatha Aqua Traders");
    expect(msg).toContain("INV-2026-0042");
    expect(msg).toContain("₹5,400.00");
    expect(msg).toContain("Balance Due:* ₹3,400.00");
    expect(msg).toContain("Outlet:* Main Store");
    expect(msg).toContain("Vehicle:* Tata Ace (KA-05-1234)");
    expect(msg).toContain("Pay via UPI ID:* manjunatha@icici");
  });

  it("builds customer statement WhatsApp message", () => {
    const msg = buildStatementWhatsAppMessage({
      customerName: "Acme Retailers",
      orgName: "Apex Supplies",
      totalInvoiced: "₹50,000.00",
      totalPaid: "₹35,000.00",
      balanceDue: "₹15,000.00",
      upiId: "apex@okaxis",
    });

    expect(msg).toContain("Dear Acme Retailers,");
    expect(msg).toContain("Apex Supplies");
    expect(msg).toContain("Total Billed:* ₹50,000.00");
    expect(msg).toContain("Outstanding Balance:* ₹15,000.00");
    expect(msg).toContain("Pay via UPI ID:* apex@okaxis");

    const zeroMsg = buildStatementWhatsAppMessage({
      customerName: "Acme Retailers",
      orgName: "Apex Supplies",
      totalInvoiced: "₹10,000.00",
      totalPaid: "₹10,000.00",
      balanceDue: "₹0.00",
      upiId: "apex@okaxis",
    });
    expect(zeroMsg).not.toContain("Pay via UPI ID");

    const usdMsg = buildStatementWhatsAppMessage({
      customerName: "Global LLC",
      orgName: "Apex Supplies",
      totalInvoiced: "$5,000.00",
      totalPaid: "$1,000.00",
      balanceDue: "$4,000.00",
      upiId: "apex@okaxis",
    });
    expect(usdMsg).not.toContain("Pay via UPI ID");
  });

  it("generates wa.me URL with pre-filled message", () => {
    const url = buildWhatsAppUrl("9876543210", "Hello World");
    expect(url).toBe("https://wa.me/919876543210?text=Hello%20World");

    const genericUrl = buildWhatsAppUrl("", "Share message");
    expect(genericUrl).toBe("https://wa.me/?text=Share%20message");
  });
});
