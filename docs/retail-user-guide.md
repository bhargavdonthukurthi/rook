# Rook for your shop: user guide

This guide is for the person who runs the shop. It uses plain words. You do not need to know anything about accounting software.

Screen names and button names are written exactly as the web app shows them. Where this guide says "see the screen", the exact wording was not confirmed when it was written.

Money amounts in the app are in your shop's currency. A "bill" is one sale you have recorded for a customer.

## 1. What Rook does for a shop

Rook keeps one running account for each customer: what they bought, what they paid, what they returned, and what they still owe. It also keeps your item list with prices, optional stock counts, and goods you hold for customers.

You switch on only the parts you need. Each part is a "module". Turn modules on in **Settings > Modules & Features** (the Retail group).

| Module (name in the menu) | What it does | What it needs |
| :--- | :--- | :--- |
| **Price book** | Your items and their prices (name, SKU, barcode, unit, category, optional cost and tax rate). Import items from a spreadsheet. Price lists (for example Wholesale) give some customers their own prices. | Nothing else. |
| **Customer accounts** | A credit account for each customer: sales, payments, returns, refunds and a "previous balance". Shows who owes you and who is late. Statements and receipts as PDF. | **Clients** (your customer list). |
| **Sales** | One page that lists every sale, for all customers, with totals for today and this month, money in by cash / UPI / card / bank, top items and top customers. You cannot create anything here except through **New sale**, which opens the same Record sale form. | **Customer accounts**. |
| **Inventory** | Stock on hand for the items where you turn on **Track stock**. Stock goes down when you sell and up when you take goods in or record a return. | **Price book**. |
| **Goods held** | A list of goods customers leave with you ("Take in goods") and hand back later ("Release goods"). | **Clients**. |

The Retail business type switches on Price book, Customer accounts and Sales for you. Inventory and Goods held are offered but start switched off. Turn them on if you need them.

## 2. First-day setup checklist

Do these once. Tick them off in order.

1. **Create the organization.** Choose **Create organization**, then the business type **Direct Sales & Quick Retail**. Enter the company name, the currency (**Operational currency**) and, if you have one, the **Tax ID / GST / VAT number**.
2. **Check the currency now.** You cannot change the currency once you have any customer sale, payment, return or price-book item. If it is wrong, fix it before you add anything. The error you would see is "The currency cannot be changed once the organization has customer account entries or price-book items".
3. **Set the timezone.** "Today" in Rook means today in your organization's timezone. It decides which bills are late, what counts as "today" on the dashboard, and the date a cashier may use. A new organization starts on UTC, so for a shop in India the day would change at 5:30 in the morning, not at midnight.
   - The web app does not yet have a screen for this. The **Timezone** box in **Settings > Organization Profile** is a separate preference and does not move the shop's day. Ask whoever supports your Rook account to set it (it is a setting called `timezone` on your organization, for example `Asia/Kolkata`; only an owner or admin can change it).
4. **Sales tax (GST / VAT), only if you charge it.** See section 7. The web app does not yet have a screen for this either. Ask whoever supports your account. Leave it off if you do not charge tax on sales.
5. **Tax number.** Put your registration number in **Settings > Organization Profile** (**Tax registration number**).
6. **Default due days.** In **Settings > General Preferences**, **Default due days** is how many days a customer has to pay when you do not pick a date. For a pay-now shop leave it at 0.
7. **Import your items.** Open **Price book**, choose **Import**, pick your CSV or Excel file and follow **Match your columns**, then **Check file**, then **Import N items**. The first row of the file must be the column headings. Items match by SKU, or by name when a row has no SKU. Tick **Create a SKU for rows that have none** if you want codes like GRO-0001 made for you. Or add items one by one with **Add item**.
8. **Turn on stock for the items you count (optional).** Switch on the **Inventory** module. In each item, switch on **Track stock**. In the item form you can enter how many you have now as opening stock. Or open **Inventory** and use **Add stock**.
9. **Add your customers.** Open **Clients** and add each customer with a name and a phone number. If you will use WhatsApp, save the phone with the country code and a plus sign, for example +91 98xxxxxxxx.
10. **Add previous balances.** For each customer who already owed you money, open their account (**Customer accounts**, then the customer) and choose **More actions > Previous balance**. Enter the **Amount owed**, the **Balance as of** date and, if you want, a **Due date**. You can add only one previous balance per customer. It is cleared first when the customer pays.
11. **Credit days.** The web app has no box for a customer's own credit days yet. The shop-wide **Default due days** (step 6) is used. On every bill you can pick the **Due date** yourself, or press the quick buttons **Today**, **7 days**, **15 days**, **30 days**.
12. **Add your team.** Open **Team & Accounts**, **Add member**, and choose the role (section 8). Give counter staff the **Cashier** role.
13. **Look at the Dashboard.** A new retail shop sees a **Get your shop ready** list that links to the steps above.

If your organization existed before the retail tools came out, owners and admins see a card on the Dashboard called **New: retail tools**. Choose **Choose modules** to open the module list, or **Not now** to hide the card. The retail modules are switched off until you turn them on. Nothing you already have changes.

## 3. The daily counter routine

### Record a sale

1. Open **Customer accounts** and choose **Record sale**, or open the customer's account and choose **Record sale**. You can also use **New sale** on the **Sales** page.
2. Pick the **Customer** (search by name or phone). For someone with no account, choose **Walk-in customer (no account)**.
3. Add what was sold under **Items**: search for or type an item, enter the quantity, check the price. The price fills in from the item (or from the customer's price list) and you can type a different price. If you do not want to list items, use **Single total** instead of **Itemised**.
4. Check the **Sale date** and **Due date**. A cashier can only use today's date.
5. Under **Payment**, enter **Paid now** if the customer pays now. Leave it empty for a credit sale. Choose the **Payment method**.
6. Look at the **Sale summary**: **Sale total**, **Paid now**, **Balance due**.
7. Choose **Save sale**.

**Cash sale and credit sale.** If you enter **Paid now**, Rook records a cash sale: the bill and the payment are saved together, and the payment goes to that bill first. Older unpaid bills of the same customer stay unpaid. If you leave **Paid now** empty, the whole bill is owed. If the customer pays only part now, the bill is "Partly paid" and the rest is owed.

**Stock.** If the item has **Track stock** on and Inventory is on, stock goes down. If you sell more than you have, the screen warns **None on hand; the sale is still allowed.** Stock may go below zero. Fix the count later (section 5).

**Receipt.** After a cash sale or a payment, a message appears with **Print receipt**. You can also open a receipt later from the row menu of any bill on the customer's account (**Receipt (A4)**, and **Receipt** for the smaller A5 size). A credit sale with no money taken has no receipt.

### Take a payment

1. Open **Customer accounts** and choose **Record payment**, then choose the customer. Or open the customer's account and choose **Record payment**.
2. Enter the **Payment date**, the **Amount received** and the **Payment method** (Cash, UPI, Card or Bank transfer).
3. Read **This payment will clear**. It lists the bills this money will pay.
4. Choose **Save payment**.

**Which bills does a payment clear?** The oldest bills first. You cannot choose. Rook adds up everything the customer owes in date order (a previous balance first, then bills by sale date) and everything they have paid, and pays the oldest bills off first. If the payment is more than they owe, the rest stays as **Credit on account** and is used on their next bills. A cash sale is the one exception: its own payment goes to its own bill first.

### Returns and refunds

1. Open the customer's account, **More actions > Record return**.
2. Pick the **Return date**. Add the returned goods under **Items** (the return is priced like a sale). Add a note about why.
3. By default the return **Reduces what they owe**. Money is not paid out. If the return is larger than what they owe, the rest becomes credit on account.
4. To pay the money back in cash at the same time, tick **Refund the customer now** and choose the **Refund method**. Only owners and admins may refund money.
5. Choose **Save return**.

A cashier can record a return only by listing the items (**Itemised**). A return by **Single total** needs an owner or admin. Returned items go back into stock when stock is tracked.

Later, an owner or admin can also use **More actions > Refund** (money paid back from credit a customer has) and **More actions > Adjustment** (a correction to the balance, with a note). Only owners and admins see these.

### Voiding a mistake

You cannot edit or delete a recorded bill, payment or return. You void it. Only an owner or admin can.

1. Open the customer's account. In the row of the entry, open the row menu and choose **Void**.
2. Enter the **Reason**.
3. Choose **Void entry**.

What happens: the entry stays on the statement, struck through, and stops counting. If you void a cash sale, its payment is voided with it. If you void a sale or return, stock is put back for the items. If you void a payment, the bills it cleared become open again. It cannot be undone. To fix a mistake, void the wrong entry and record the right one.

### Share a statement on WhatsApp

1. Open the customer's account and choose **Download or share statement**. Pick a date range first if you do not want the whole history.
2. In the preview choose **Download PDF**, or **Share**.
3. **Share** opens your device's share sheet when the browser supports it. Choose WhatsApp.
4. On a computer that cannot share files, Rook downloads the PDF and shows **Open WhatsApp**. WhatsApp opens with a short message (customer name, amount due, date). Attach the downloaded PDF yourself.

Rook sends nothing by itself. The message goes to the customer's number only when the saved phone starts with a plus sign and country code. Otherwise WhatsApp asks you who to send it to.

## 4. The weekly and monthly routine

**Who owes you (collections).**
1. Open **Customer accounts**. The top strip shows **Total owed**, **Customers owing** and **Overdue**.
2. In **Show**, choose **Owing money** (everyone with a balance) or **Overdue** (bills past their due date).
3. The **Balance owed**, **Overdue** and **Last payment** columns tell you who to call. A bill is overdue from the day after its due date.
4. Open a customer and send the statement as in section 3.

The Dashboard shows the same figures in **Who owes you**, **Owed by customers** and **Overdue**.

**Stock check.**
1. Open **Inventory**. Use the filters **Low stock** (at or below the reorder level) and **Negative stock** (sold or removed more than recorded).
2. Count the shelf. If the count differs, an owner or admin uses **Adjust stock** to correct it. Members can use **Add stock** for opening stock, purchases and returns. Stock adjustments are recorded and can be seen in **View movements**.
3. Set a **Reorder level** on an item so it shows as low in time.

**Sales page.**
1. Open **Sales**. Pick a date range (see the screen for the choices).
2. Read the totals (today, this month, **Paid vs on credit**), **Sales by day**, **Money received by method**, **Top items**, **Top customers** and **Margin (estimate)**.
3. The list below shows every sale with its status (paid, part paid, not paid, void). Filter by customer or status. Open a sale to see the lines and which payments settled it.

The margin is an estimate. It uses each item's cost price as it is today, and only for items that have a cost. Cashiers and viewers do not see cost or margin.

**Export.** There is no export of sales or statements to a spreadsheet yet. Statements and receipts download as PDF. An owner can download everything in the organization as one JSON file from **Settings > Data & Export** (**Export to JSON**). That file includes items, price lists, stock movements, customer account entries and goods held (the text on that screen has not been updated to say so).

## 5. Stock and goods held

- **Track stock** is per item. Only tracked items move. An item without it never changes stock.
- Stock on hand is worked out from the history of movements. Nothing is overwritten. To correct a number you add a movement.
- Movements: opening stock, purchase, sale (automatic), return, void restore (automatic), adjustment (owner or admin).
- Invoices that use items from the price book also move stock when the invoice is issued, and put it back if the invoice is voided.
- **Goods held** is separate from stock. **Take in goods** when a customer leaves something with you (give a description, quantity, unit and, if you use one, a **Ticket reference**). **Release goods** when you hand it back. A receipt stays on the list until everything is released. Cashiers can take in and release. Editing a holding needs a member or above. Deleting needs an owner or admin.

## 6. Price lists

A price list is a set of prices for a kind of customer, for example Wholesale. Items always have a base price. A list only needs prices for the items that are different. An item with no price in the list uses its base price. If you change a base price later, every list that does not have its own price for that item changes too.

**Create a list.** (Owner or admin.)
1. Open **Price book**, then the **Price lists** tab.
2. Choose **New price list**. Enter a **Name** (for example Wholesale) and an optional **Description**. Choose **Save price list**.

**Fill the prices.**
1. Open the list.
2. Type a price against each item, or use **Fill from base price**: choose **minus** or **plus**, enter a **Percentage (%)**, choose the **Rounding**, and choose **Apply to N items**. It applies to the items that match your current search and filter, for example one category. It does not save until you choose **Save changes**.
3. Or choose **Import prices**: use the **Download CSV template**, fill in **SKU** and **Price**, then **Check file** and **Save N prices**. A row with no price removes the item's price from the list.

**Give the list to a customer.** Open the customer's account. Under the name you will see **Price list**. Pick the list there. Pick none to go back to base prices. This needs an owner, admin or member.

**At sale time.** When you add an item to a sale, the price comes from that customer's list (or the base price if the list has none for that item). The **Price** box can always be changed on the line. A walk-in customer has no list, so base prices are used.

**Archive and delete.** A list used by customers cannot be deleted. Archive it instead. Customers on an archived list are charged base prices until you restore it. Deleting a list removes its prices, not the items.

## 7. Sales tax (optional)

Tax is off unless you switch it on. While it is off, nothing about sales, statements or receipts changes.

**Status in the web app.** The web app does not yet show tax in the sale form, on screens or in the PDFs. Switching the option on is done through the API by whoever supports your account (owner or admin permission is needed). Check the screens before you rely on it.

When the option is on, these are the rules.
- You set whether tax is **added on top** of your prices (exclusive) or **already inside** your prices (inclusive), a default rate (a percent such as 7.5), and a label such as GST or VAT.
- Each line uses its own rate if one is given, else the item's tax rate, else the organization default rate, else 0.
- Exclusive: the customer owes the line amount plus the tax. The bill total includes the tax.
- Inclusive: the price already includes the tax. The bill total is the sum of the line amounts. The tax part is shown separately.
- The tax is worked out per line and rounded half up, so the lines always add up to the bill.
- Everything that depends on the amount owed (balance, overdue, cash sale, what a payment clears) uses the total with tax.
- A return made from lines is taxed the same way. A return by single total cannot be split and carries no tax.
- Past sales are never changed. Switching the option on, off or changing the rate only affects sales you record afterwards.
- Your tax number on receipts is the one in your organization profile.

## 8. Who can do what (roles)

You choose a role for each person in **Team & Accounts**. The table is the one in the API contract (`docs/retail-api-contract.md`, "Roles and the cashier"). "Yes" means allowed.

| Task | Owner | Admin | Member | Cashier | Viewer |
| :--- | :---: | :---: | :---: | :---: | :---: |
| See customers, accounts, statements, items, price lists, stock levels, sales | Yes | Yes | Yes | Yes | Yes |
| See cost price, stock value and margin | Yes | Yes | Yes | No (hidden) | No (hidden) |
| Record a sale (credit or cash), take a payment | Yes | Yes | Yes | Yes (today's date only) | No |
| Record a return by lines | Yes | Yes | Yes | Yes (today's date only) | No |
| Record a return by amount alone | Yes | Yes | Only if stock is not tracked | No | No |
| Refund money (**Refund the customer now**, **Refund**) | Yes | Yes | No | No | No |
| Adjustments, void an entry | Yes | Yes | No | No | No |
| Previous balance | Yes | Yes | Yes | No | No |
| Add or edit customers, assign a price list | Yes | Yes | Yes | No | No |
| Delete a customer | Yes | Yes | No | No | No |
| Add or edit items, import items | Yes | Yes | Yes | No | No |
| Archive, restore or delete an item | Yes | Yes | No | No | No |
| Create, rename, archive or delete a price list | Yes | Yes | No | No | No |
| Set prices in a list, import prices | Yes | Yes | Yes | No | No |
| Add stock (opening, purchase, return) | Yes | Yes | Yes | No | No |
| Stock adjustment | Yes | Yes | No | No | No |
| Take in goods, release goods | Yes | Yes | Yes | Yes (today's date only) | No |
| Edit a goods holding | Yes | Yes | Yes | No | No |
| Delete a goods holding | Yes | Yes | No | No | No |
| Change organization settings, timezone, modules, tax option | Yes | Yes | No | No | No |
| Add or remove team members | Yes | Yes (cashier, member and viewer only) | No | No | No |

A cashier also cannot use Team & Accounts, Settings, Projects, Invoices, Employees and similar screens. If a screen gives the message "Your organization role cannot perform this action", that role is not allowed to do it.

## 9. Questions and answers

**1. I recorded a payment but a bill is still open. Why?**
Payments clear the oldest bills first, not a bill you pick. Open the customer's account and look at the **Bill amount**, **Paid or returned** and **Balance owed** columns of their statement. An older bill, or a previous balance, probably took the money first. The payment row on the statement lists exactly which bills it cleared.

**2. Can I choose which bill a payment clears?**
No. Payments always clear the oldest bills first. The one exception is a cash sale: the money taken when you record the sale clears that sale. If you need a different result, ask an owner or admin to void the payment and record it again with the right date, or to use an adjustment with a note.

**3. A customer paid more than they owed. Where does the extra go?**
It stays as **Credit on account**. The next bills use it first. An owner or admin can pay it back with **More actions > Refund**.

**4. Can stock go below zero?**
Yes. Selling more than the recorded stock is allowed on purpose (the screen warns you). Such items appear under **Negative stock** in Inventory. Correct the count with **Adjust stock** (owner or admin).

**5. What happens if I delete a customer?**
You cannot delete a customer who has any sale, payment, return, previous balance (even voided ones) or any goods held. The message is "This customer has account entries (sales, payments, returns or an opening balance) and cannot be deleted". The walk-in customer cannot be deleted at all. A customer with no history can be deleted by an owner or admin. There is no archive for customers yet.

**6. Why can't I change the currency?**
Amounts are stored as plain numbers in the shop's currency. Changing the currency would silently change what they mean. So it is blocked once the shop has any customer entry or price-book item.

**7. Archive or delete an item?**
Archive it. An archived item stays in the history and can be restored, and its stock stays on record. You cannot delete an item that has stock history or that was used on a sale or an invoice or quote. Delete is only for an item added by mistake that was never used.

**8. How do I correct a wrong price on a sale I already saved?**
Void the sale (owner or admin), then record it again. Recorded entries cannot be edited.

**9. How do I correct a previous balance?**
Only one previous balance can be active per customer. Void the wrong one (owner or admin) and add the right one. Or use an **Adjustment** with a note.

**10. A cashier cannot use yesterday's date. Why?**
A cashier may only record entries dated today in the organization's timezone, so a till cannot rewrite past days. An owner, admin or member can use another date. If the date looks wrong for everyone, check the organization's timezone (section 2, step 3).

**11. Why does the dashboard say "yesterday" for sales I made after midnight?**
The shop's day follows the organization timezone, which starts as UTC. Ask for it to be set to your zone.

**12. What does overdue mean?**
A bill is overdue from the day after its due date while something on it is still unpaid. The customer's overdue figure counts only the unpaid part of overdue bills.

**13. Why does the walk-in customer not appear in the customer list?**
It is a system customer for people with no account. The list hides it by default. Its unpaid sales still count in the owed totals on the dashboard, so avoid selling on credit to the walk-in customer.

**14. Does a return cancel the original sale?**
No. A return is not linked to the sale it came from. It is recorded as its own entry and reduces what the customer owes. On the statement it is settled in date order like any other credit.

**15. What does "Receipt" show for a credit sale?**
Nothing. A receipt is for money taken. A credit sale has no receipt until a payment is recorded. Share the statement instead.

**16. Where is the Flutter app in all this?**
The retail modules (Price book, Customer accounts, Sales, Inventory, Goods held) are web-app only. The older Flutter mobile app does not have these screens. It also does not know about the Cashier role, so do not manage team members from it. If you switch modules or presets from it, retail modules may be turned off again. Use the web app for the retail setup.

**17. Can I print on a thermal (receipt roll) printer?**
Not yet. Receipts and statements are PDF files (A4, or A5 for receipts). You can print them on a normal printer or share them.

**18. Can I import customers?**
Not yet. Items and prices can be imported from a spreadsheet. Customers are added one at a time in **Clients**.

**19. Where is my aging report or credit limit?**
Not available yet (see section 10). **Customer accounts** with **Show: Overdue** is the closest thing to an aging view.

**20. I switched a module off. Did I lose my data?**
No. Switching a module off hides it. The data stays. Switching it on brings it back. You cannot switch off a module that another module needs (for example Customer accounts while Sales is on), and you cannot switch on Inventory without Price book.

**21. Is my data safe if a cashier makes a mistake?**
Nothing recorded is ever overwritten. A mistake is fixed by voiding it, and the voided entry stays visible on the statement with its reason.

## 10. Not available yet

These are not built. Do not plan around them.

- Thermal (receipt roll) printing. Receipts are PDF (A4 and A5).
- Importing customers (opening balances too). Add customers and previous balances one by one.
- Exports of sales, statements or stock to a spreadsheet. Only PDFs, and the owner's full JSON export.
- Reports such as an aging report (30/60/90 days), profit and loss, or sales by category.
- Customer credit limits.
- End-of-day cash close or till reconciliation.
- Tax on screens and PDFs in the web app, and a screen for the tax option (the backend has it).
- A screen to set the organization timezone, and a box for a customer's own credit days.
- Choosing which bill a payment clears.
- Linking a return to the sale it came from.
- Archiving a customer. A customer with history can only be kept.
- More than one currency per shop for retail.
- Percentage-based price lists that follow the base price automatically. Lists hold fixed prices per item (the **Fill from base price** button is a one-time fill).
- More than one stock location.
- Sending statements or reminders automatically. Rook never sends anything on its own.
