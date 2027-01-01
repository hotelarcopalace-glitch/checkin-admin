// What the online quotation (/quote) offers, and the terms printed on its PDF.
// Used by the form in the browser and by the server: keep it free of server-only imports.
// Prices are the ones in the homepage pricing table (public/index.html); change both together.

export type QuoteModule = { key: string; name: string; price: number; description: string };

export const QUOTE_MODULES: QuoteModule[] = [
  {
    key: "front",
    name: "Front Office Module",
    price: 10000,
    description:
      "Rooms Check-in, Advance Receipt, Checkout Bills & various billing styles such as Split Billing, Part Billing, " +
      "Bill Estimate, Dummy Bill & other billing structures. Includes Payment Receipts, Petty Cashbooks, Voucher " +
      "Posting facility for food bill, phone, laundry, misc. etc., Room Reservations & receipts of advances for " +
      "reservations and other reservation features for viewing room status.",
  },
  {
    key: "fnb",
    name: "F&B Module",
    price: 5000,
    description:
      "Restaurant, Bar & Room Service billing, Settlement & GST Reports. The steward picks the room or table on the " +
      "phone and sends the order. The KOT prints in the kitchen and is added to that room or table. Billing & " +
      "Settlement from the phone too.",
  },
  {
    key: "house",
    name: "House Keeping Module",
    price: 5000,
    description: "Room Cleaning, Maintenance, Guest Complaints, Lost & Found.",
  },
  {
    key: "multi",
    name: "Multi User Module",
    price: 5000,
    description: "Software can be operated on multiple computers simultaneously (needed for more than one computer).",
  },
  {
    key: "stock",
    name: "Stock & Inventory",
    price: 5000,
    description: "Stock items, vendors, purchase and issue tracking, min/max levels and stock valuation.",
  },
  {
    key: "owner",
    name: "Office Sync & Owner's Phone App",
    price: 5000,
    description:
      "Owner's phone app: occupancy, room status, sold rooms, collection and sales of the day, month & year on " +
      "Android phone or iPhone, straight from the Night Audit Summary. Office Sync: the head office computer opens " +
      "a view-only copy of the hotel's data over the internet.",
  },
];

export const GST_PERCENT = 18;

const LICENCE_VALID_TILL = "31st March 2028";
const AMC_CHARGES = "Rs. 12,500/-";

export const QUOTE_TERMS: { heading: string; text: string }[] = [
  {
    heading: "Warranty:",
    text:
      "License key will be issued after realization of complete payment before the due date of the Invoice, which " +
      `will be valid up to ${LICENCE_VALID_TILL}. After this, it is required to pay ${AMC_CHARGES} annual ` +
      "maintenance charges, which is essential, and a new License key will be issued.",
  },
  {
    heading: "Annual Maintenance Contract:",
    text:
      `After ${LICENCE_VALID_TILL}, Annual Maintenance Charges will be ${AMC_CHARGES} of above price and GST as ` +
      "applicable. If the software prices are changed, Annual Maintenance Charges can vary accordingly. After " +
      "raising the Invoice of annual maintenance charges, it is required to clear the dues within the due date, and " +
      "then a new License Key will be issued. Annual Maintenance includes 24 hours mobile or telephone support and, " +
      "if required, onsite support will also be provided. Annual Maintenance is essential and includes FREE " +
      "UPGRADES provided by our company, but this does not include any customized or additional development " +
      "required by the user.",
  },
  {
    heading: "Training & Support:",
    text: "Staff training will be provided online. 24 hours online support will be provided.",
  },
];

export function quoteTotals(modules: { price: number }[]) {
  const total = modules.reduce((sum, m) => sum + m.price, 0);
  const gst = Math.round(total * GST_PERCENT) / 100;
  return { total, gst, net: total + gst };
}

export const rupees = (n: number) =>
  "Rs. " + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const quoteNumber = (id: number | string) => "CHK-Q" + String(id).padStart(4, "0");
