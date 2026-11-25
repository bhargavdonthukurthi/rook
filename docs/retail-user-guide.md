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
3. **Set the timezone.** "Today" in Rook means today in your organization's timezone. It decides which bills are late, what counts as "today" on the dashboard, and the date a cashier may use. An organization left on UTC changes day at UTC midnight, so for a shop in India the day would change at 5:30 in the morning, not at midnight. The web app starts a new organization on your device's timezone, but organizations made before this was added are on UTC.
   - When you create the organization, the **Timezone** box starts as your device's timezone: check it before you save. For an organization that already exists, an owner or admin opens **Settings > Organization Profile**, opens **Business details & regional preferences**, chooses the **Timezone** (for example `Asia/Kolkata`) and saves the profile. While the timezone is still UTC and your device is somewhere else, owners and admins see a notice on the retail Dashboard and in Settings, **Your shop timezone is UTC. Set it so daily totals match your day.**, with a **Set timezone** button. **Not now** hides it in that browser.
4. **Sales tax (GST / VAT), only if you charge it.** See section 7. An owner or admin switches it on in **Settings > Taxes & VAT**, in the **Sales tax** section. Leave it off if you do not charge tax on sales.
5. **Tax number.** Put your registration number in **Settings > Organization Profile** (**Tax registration number**).
6. **Default due days.** In **Settings > General Preferences**, **Default due days** is how many days a customer has to pay when you do not pick a date. For a pay-now shop leave it at 0.
7. **Import your items.** Open **Price book**, choose **Import**, pick your CSV or Excel file and follow **Match your columns**, then **Check file**, then **Import N items**. The first row of the file must be the column headings. Items match by SKU, or by name when a row has no SKU. Tick **Create a SKU for rows that have none** if you want codes like GRO-0001 made for you. Or add items one by one with **Add item**. With the **Inventory** module on, the file can also have an **Opening stock** column (how many you have now): those items start tracking stock with that quantity. Items that already have stock history keep it.
8. **Turn on stock for the items you count (optional).** Switch on the **Inventory** module. In each item, switch on **Track stock**. In the item form you can enter how many you have now as opening stock. Or open **Inventory** and use **Add stock**.
9. **Add your customers.** Open **Clients** and add each customer with a name and a phone number, or bring them all in at once with **Import customers** (see **Moving your existing customer book** below). If you will use WhatsApp, save the phone with the country code and a plus sign, for example +91 98xxxxxxxx.
10. **Add previous balances.** For each customer who already owed you money, open their account (**Customer accounts**, then the customer) and choose **More actions > Previous balance**. Enter the **Amount owed**, the **Balance as of** date and, if you want, a **Due date**. You can add only one previous balance per customer. It is cleared first when the customer pays.
11. **Credit days and credit limit (optional; owners and admins).** Open a customer's account, choose **More actions > Edit credit terms**, and enter **Credit days** (how many days this customer has to pay; empty uses the shop-wide **Default due days** from step 6) and a **Credit limit** (the most they may owe at one time; empty means **No limit**, and 0 means no credit at all). See **Credit limits** in section 3. On every bill you can still pick the **Due date** yourself, or press the quick buttons **Today**, **7 days**, **15 days**, **30 days**.
    - **Bill numbers (optional).** In **Settings > General Preferences > Bill numbers** you can change the text in front of the numbers of sales bills (default `S-`), payment receipts (`R-`) and returns (`RT-`). See **Bill numbers** in section 3.
12. **Add your team.** Open **Team & Accounts**, **Add member**, and choose the role (section 9). Give counter staff the **Cashier** role.
13. **Look at the Dashboard.** A new retail shop sees a **Get your shop ready** list that links to the steps above.

If your organization existed before the retail tools came out, owners and admins see a card on the Dashboard called **New: retail tools**. Choose **Choose modules** to open the module list, or **Not now** to hide the card. The retail modules are switched off until you turn them on. Nothing you already have changes.

### Moving your existing customer book

If your credit book (khata) is on paper or in a spreadsheet, you can bring all your customers, and what each one owes you today, into Rook in one go. Owners, admins and members can do this.

1. Prepare a spreadsheet (CSV or Excel) with one row per customer. The first row holds the column headings. Rook understands **Name** (the only required column), **Phone**, **Email**, **Address**, **Previous balance** (what the customer owes you today), **Date of the balance**, **Due date**, **Credit days** (how many days the customer gets to pay) and **Credit limit** (the most the customer may owe you). In the import window choose **Download CSV template** to start from a ready file.
2. Open **Customer accounts** and choose **Import customers**, then pick your file. Rook matches your columns by their headings. Check them under **Match your columns** and change any that are wrong.
3. Under **If a customer already exists**, choose **Leave their details as they are** or **Fill in blank details only**. A customer already in Rook is found by phone number first (only the digits count, so 98765 43210 and 98765-43210 are the same), then by name (capital letters and extra spaces do not matter). A phone number that came from a Rook export file is read correctly. The walk-in customer is never touched.
4. Choose **Check file**. Rook lists every row as **New customer** or **Already a customer** and tells you how many previous balances will be added and what they come to in total. Rows with problems are listed first with the reason. Fix them in your file, or choose **Leave those rows out and import the rest**.
5. Choose **Import N customers**. A file of more than 500 rows is sent in batches while you wait. If a batch is refused, nothing from that batch is saved and the window says which rows to fix. Fix the file and import it again: customers already added are found again, so nothing is added twice. If the connection drops, the window says a batch "may have been saved" and asks you to check the customer list before importing again.

Good to know:

- A **Previous balance** is exactly the same as one entered by hand (**More actions > Previous balance**): one per customer, and it is cleared first when the customer pays. If a customer already has one, the balance in your file is not added and the preview says so, so importing the same file twice is safe. A customer who is already in Rook but has no previous balance still gets one from your file.
- Write amounts the way you normally do: 1,234.50 and 12,34,567 are both read exactly. A balance cannot be negative. To record money a customer has paid you in advance, record a payment on their account after the import.
- Write dates as 2026-03-31. A date such as 31/03/2026 also works when the day and month cannot be mixed up (31/03 can only be the 31st of March, but 03/04 is refused). Leave **Date of the balance** empty to use today. Leave **Due date** empty to use the customer's own credit days or the shop's **Default due days** counted from the balance date.
- **Credit days** and **Credit limit** are optional whole numbers and amounts. Leave a cell empty to leave that term unset. A limit of 0 means the customer gets no credit. For a customer already in Rook, they are filled in only with **Fill in blank details only**, and only where that customer has no value yet: a term you set before is never changed by an import.
- The same name or the same phone number twice in one file is a problem for the second row: each customer can appear once.
- Items can carry an **Opening stock** column in the same way (see step 7 above and the Inventory module).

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

### Credit limits

A credit limit is the most a customer may owe you at one time. An owner or admin sets it on the customer (**More actions > Edit credit terms**); members cannot, because a member who could clear a limit would get around the **Block** setting. The customer's account then shows **Credit days**, **Credit limit** and **Available** (what they can still buy on credit), and an **Over limit** badge when they owe more than the limit. On **Customer accounts** the **Show** filter gains **Over credit limit** once any customer is over.

What a limit does is decided once for the whole shop, by an owner or admin, in **Settings > General Preferences > Customer credit**:
- **Off** (the default): limits are only shown; they never affect a sale.
- **Warn**: a sale that takes the customer over their limit is recorded, and the person selling is told (a notice in the sale form, and a message after saving).
- **Block**: such a sale is refused. The sale form says by how much it goes over and turns **Save sale** off. An **owner or admin** gets a box **Allow this sale anyway** to record it over the limit once (it is noted in the activity log); a member or cashier cannot, and should take part of the money now (**Paid now**) or ask an owner or admin.

Only the part of a sale that is **not paid now** counts, and a balance exactly equal to the limit is allowed. Payments, returns, previous balances and adjustments are never stopped. The walk-in customer has no account and no limit.

### Bill numbers

Sales bills, payment receipts and returns are numbered separately, six digits after a prefix: `S-000123`, `R-000045`, `RT-000007`. An owner or admin can change the three prefixes in **Settings > General Preferences > Bill numbers** (1 to 10 letters, numbers, `-` or `/`; it must end with a letter, `-` or `/`; the three must be different; `RF-`, `OB-` and `AD-` are kept for refunds, previous balances and adjustments). A live example shows how a number will look.

**Changing a prefix starts a new numbering; old numbers do not change.** If your bills were `S-000001` to `S-000040` and you choose `INV-`, the next bill is `INV-000001`; if you later go back to `S-`, it continues at `S-000041`. Numbers are never reused, not even after a void.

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

### Close the day (owners and admins)

At the end of the day, count the money and close the day. Open **Reports** (in the menu, under **Sales**) and choose **Day close**.

1. The tiles show the day's **Sales**, **Money in** (taken at the counter and payments received), **Money out** (refunds paid back) and **Money in the till** (cash taken, less cash paid back). The table below shows, for each of **Cash**, **UPI**, **Card** and **Bank transfer**, what Rook **expects**.
2. Count the cash drawer, and the UPI, card and bank amounts you checked, and type each one in **Counted**. Rook shows the difference as you type: **Short by ...**, **Over by ...** or **Matches**. You can leave a method empty if you did not count it, but count at least one.
3. Add a **Note** if you want to remember something (for example why the drawer is short), then choose **Close day** and confirm.

Close the day while the till is quiet: if a sale or payment dated that day is recorded while you close, Rook refuses with a message and you close again (the figures are then recalculated). Closing **locks the day**: nobody can record or void a sale, payment or return dated that day until an owner or admin reopens it. The page then shows who closed it, when, what was counted and the difference. If you find a mistake, an owner or admin chooses **Reopen day**, gives a reason, fixes the entry, and closes the day again with a new count. Do not put personal data in the reason: it is kept in the activity log.

- You can close today or an earlier day (not a day that has not happened yet), once. The day follows the date of the entries and your shop's time zone.
- **Closed days** at the bottom lists every closed day; choose a date to see its figures.
- A member or a viewer can read the day and the list of closed days but cannot close or reopen it. A cashier sees only today's totals (see the counter card).
- Rook expects the cash to be: cash taken at sales + cash payments received - cash paid back as refunds. A return that is only credited to the customer's account pays nothing out, so it is not subtracted. A sale or payment you voided is not counted.

## 4. The weekly and monthly routine

**Reports.** Owners, admins, members and viewers open **Reports** in the menu (it appears when the **Sales** module is on). Every report has an **Export** button for a CSV file, and each is read-only.
- **Aging:** who owes you, and how late. The five tiles split what customers owe into **Not yet due**, **1-30 days late**, **31-60**, **61-90** and **Over 90 days late**; choose a tile to list only the customers who owe in that bucket. Pick **As of** to see it for another date. A bill is late from the day after its due date (a bill without a due date counts from its bill date). A customer's total is the balance on their statement.
- **Sales by:** sales for a period by **Item**, **Customer**, **Category**, **Day** or **Paid by**, with a chart, the share of each row and (for owners, admins and members) an estimated margin. A sale entered as a total only, with no items, is listed as "Sales without items"; an item without a category is under "Uncategorised".
- **Stock value:** what the stock on hand is worth at cost, by item or by category. Items without a cost price are counted as "No cost price" and left out of the value; archived items that still hold stock are listed and marked. Viewers do not see costs or values.
- **Tax:** tax charged on sales less tax given back on returns, by rate and by month, with your registration number. It is empty when sales tax is off.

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

**Export to a spreadsheet.** Customers, a customer's statement, sales, payments received, items, stock, a price list and goods held each have an **Export** button at the top of their screen. It downloads the list you are looking at, with the filters and the search you have chosen, as a CSV file. Open it in Excel (accents and names show correctly). Money has no symbol so you can add it up; the currency is in its own column. Names and notes that start with a sign such as = or + are saved with a leading apostrophe so Excel treats them as text.

- **Who:** owners, admins, members and viewers. A cashier does not see the button. Viewers do not get the cost columns in the item and stock files.
- **Size:** one file holds up to 100,000 rows. If you ask for more, Rook says "This export has more than 100,000 rows; narrow the filters and try again": pick a shorter date range or a filter.
- **Payments received:** the button exports customer account payments only (invoice payments are not included). It is hidden when only invoice payments are listed.
- **Statement:** the file has one line per entry: the bill amount, what was paid or returned, the running balance and which receipts settled which bills. A voided entry stays in the file marked **Void**.
- **File names:** for example `customers-2026-10-31.csv`, with today's date in your shop's time zone.
- **Whole organization:** an owner can still download everything as one JSON file from **Settings > Data & Export** (**Export to JSON**). That screen lists what the file contains; the day-close records are in it too. Statements and receipts also download as PDF.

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

**Where to find it.** An owner or admin opens **Settings > Taxes & VAT** and finds the **Sales tax** section (it shows only while the **Customer accounts** module is on). Tick **Charge tax on customer sales**, tick **Prices already include tax** if the prices you enter already contain it, enter a **Default tax rate (%)** (leave it empty to use the shop's default tax rate from the same page) and a **Tax name** such as GST or VAT, then choose **Save sales tax**. Once it is on:
- The **Record sale** and return forms show a **Tax %** box on each line (the item's own rate fills in and you can change it). The summary shows the **Subtotal**, the tax for each rate and the total.
- Receipts and statements print the tax, with your tax name and registration number.
- **Reports** has a **Tax** tab, and the **Sales** page shows a **Tax collected** tile.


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

## 8. Document templates

The template editor shows the real PDF pages: click a block on the page to edit it, drag a row to move it, and use the "Editing view" switch at the top to go back to the older canvas. The page redraws about a third of a second after each change.

A document template decides how your quotes and invoices look when they are printed or shared as a PDF: colours, which details show, the table style, the totals, the footer and the page. You make a template once and every new quote or invoice can start from it. Customer statements and receipts are not templates of their own: they use the brand colour and logo from **Settings > Branding & Assets**, and on A4 paper (customer statements, the client statement, A4 receipts, payment applications, payslips and HR letters) they also follow your **default invoice template**: its header look, footer text and, when it uses a letterhead, the letterhead page (HR letters keep their own page layout choice for the letterhead). Thermal and A5 receipts stay as they are. Without a default invoice template nothing changes. Statements and receipts are always printed in English.

Templates are for **Quotes** and **Invoices** only, and the screens appear while the **Quotes** or **Invoices** module is on.

**Where to find them.**
- **Settings > Branding & Assets**, then **Document templates**.
- Or open a quote or invoice and choose **Manage templates** next to the **Document design** box (see the screen for its exact position on the form).

**The gallery.** The page is called **Document templates**. The tabs **Quotes** and **Invoices** switch between the two types. Under the title it shows how many templates you have, for example "2 of 8 templates".
- **Your templates** are the ones you made. Each card shows a **picture of the first page** on top, then its name and, folded under **Details**, a few plain lines about its settings and its accent colour. The one new documents start from carries a **Default** badge.
- **The pictures** are the real PDF page drawn with sample data (clearly marked "Sample"), your own company details, logo, colours and letterhead, so they match what prints. They are drawn only for the cards you can see, a few at a time, so a long list stays quick; a grey placeholder holds the place until the picture is ready. If a picture cannot be drawn, the card shows the plain text details instead. After you change your logo, letterhead or company details the pictures draw again.
- **Search and sort.** Type in **Search templates by name** to show only the templates and starters whose name contains your words (capital letters do not matter). If nothing matches, Rook says so and offers **Clear search**. **Sort by** orders your own templates: **Default first** (the default, then the order you made them in), **Name A to Z** or **Recently changed**. Starters keep their own order.
- **Used by N documents.** When Rook can count them, each of your templates says how many quotes and invoices were made from it, for example "Used by 3 documents". Deleting a template then says "3 documents were created from it; they keep their design." If the count is not available the line is simply left out.
- **Export and import.** In a card's menu, **Export** saves the template as a small file named like "Standard quote.rook-template.json". It holds the design only: no company details, no logo, no sample data and nothing about who made it. Owners and admins can choose **Import template** at the top of the page and pick such a file, from this organization or another one, to add it as a **new** template (the same name gets "(imported)", then "(imported 2)" and so on) and open it. A file that is not a Rook template, was made by a newer version, or is larger than about 64 KB is refused with a plain message and nothing is added. Your company header and logo always come from the organization you import into.
- **Starters** are five ready-made designs: **Classic Corporate**, **Subcontracting & BOQ**, **Modern Agency**, **Clean Minimal** and **Official Letterhead**. They are built in and cannot be changed. Choose **View** to look at one.

**Make your own template.** (Owners and admins.)
1. In **Starters**, choose **Customise** on the design you like. Rook makes a copy named, for example, "Modern Agency (custom)" and opens it.
2. Or choose **New template**, type a **Name**, pick **Start from** (a starter, or one of your own templates) and choose **Create template**. A template is for quotes or for invoices, and that cannot be changed later.
3. Change what you need in the editor (below), then choose **Save**.

**The editor.** The page is called **Edit template**. The settings are on the left in collapsible sections, and the preview is on the right. On a narrow screen use **Settings** and **Preview** to switch, or the **Preview** button.
- **Brand:** **Accent colour**, **Show logo**, **Show Arabic name**, **Show tagline**, **Show address, email and phone**, **Show tax registration number**, **Show company registration number**. A switch whose detail is missing from your organization profile says "Not set for your company yet, so nothing prints."
- **Header:** **Document title**, **Reference label**, **Bill to label**.
- **Client details:** **Show client address**, **Show client email**, **Show project**, **Show subject**.
- **Table:** **Show column headings**, **Header style** (**Solid colour**, **Charcoal**, **Light**, **None**), **Grid** (**Bordered**, **Horizontal lines**, **Minimal**) and **Row spacing** (**Compact**, **Standard**, **Relaxed**).
- **Totals:** **Subtotal line**, **Tax line**, **Retention line** and **Boxed totals**. Some page layouts always box the totals, and the switch then says so.
- **Footer:** **Notes heading**, **Terms heading**, **Show bank details** (invoices only), **Signature line** (with **Signatory name** and **Signatory title**) and **Stamp box** (with **Stamp box label**).
- **Page:** **Paper and margins** (**Organization default**, **Letterhead**, **Standard**, **Classic corporate**, **Construction**, **Creative studio**, **Compact**) and **Section order**: use the up and down arrows to move a section and the eye to hide or show it.

Payment terms and notes print only where the template has a terms or notes block.

**Your letterhead.** If you uploaded a letterhead in **Settings > Branding & Assets**, you can print on it. In the editor open the **Document** tab, find **Letterhead** and switch on **Print on my letterhead**.
- Your letterhead now shows behind the page while you edit, exactly as it prints. It repeats on every page, and a faint dashed line marked "Page 2", "Page 3" shows where the pages break. If you have not uploaded one yet, the page says "No letterhead uploaded yet" with a link to **Settings > Branding & Assets**. If the file cannot be read it says "Could not show your letterhead."
- **Company details on the letterhead page** decides what happens to your company name and details on that page. **Print them** prints them on top of the letterhead. **Leave the space empty (my letterhead already has them)** keeps that space free, so only your own letterhead shows. A line under the choice says in one sentence what the PDF will do.
- When the details are left empty, the company header block on the page is shown faded with the note "Not printed: your letterhead provides these", so the page matches the PDF.

**The company header.** Click the header at the top of the page to change how it looks. Besides the show and hide switches you can set:
- **Alignment** (**Left**, **Centre**, **Right**), **Company name size** and **Details size** (**Small**, **Medium**, **Large**).
- **Text colour**: **Brand colour**, **Dark** or **Grey**.
- **Logo position** (**Above the name**, **Left of the name**, **Right of the name**) and **Logo size**.
- **Space above the header (mm)**, to move the header down, for example to clear a printed logo on your own paper.
- **Where this comes from** lists each detail (logo, company name, Arabic name, tagline, address, email, phone, tax and registration numbers) with its current value, or "Not set" with a link to **Settings**. The details always come from your organization profile and Branding & Assets, never from the template, and Rook never makes up a detail you have not entered. If everything is empty the header shows "Company details are not set" in the editor only; nothing is printed for it.

**Printed text and labels.** In the **Document** tab, **Printed text** has three settings.
- **Print the document's additional details** (on by default): the extra label and value lines you type on a quote or invoice print as an **Additional details** block under the details of the page. Switch it off to leave them out. The sample preview has no such lines, so it shows nothing for this.
- **Footer text on every page**: a line printed at the bottom of every page next to the page number, up to 200 characters. You can insert merge fields such as your company name or phone number. A line whose fields are all empty is left out.
- **Language of the fixed labels**: **English**, **Arabic** or **English and Arabic**. This changes only the labels Rook adds itself (**Date**, **Account name**, **IBAN**, **Retention release**, **Bank Details** and so on). Your own titles, column names and notes print exactly as you typed them.
A line in your text that uses merge fields and whose fields are all empty is not printed at all, so you no longer get a lone "Valuation period:". To use an additional detail in your text, insert **Additional detail** and replace `field_name` with its label in lower case, with `_` between words (the label "PO number" becomes `{{custom.po_number}}`).

**Tax numbers and amount in words.**
- **Your client's tax number.** In **Clients**, the form has a **Tax number** field (GST, VAT or TRN, up to 50 characters). When you pick that client on a quote or invoice the number is copied into the document, where you can still change it (**Client tax number** under **Bill to**). A client card in the template prints it under the address and email as, for example, "TRN: 100482910300003", using the same label as your own tax number. Select the card and use **Show client tax number** to hide it. A document with no number prints nothing extra.
- **Amount in words.** Select the totals block and switch on **Show amount in words**. The total is written out under the totals, for example "UAE Dirhams One Thousand Two Hundred and Fifty Only" (Indian rupees use lakh and crore). It is in English, and nothing is printed for a total of zero or less.
- **CGST and SGST.** Select the totals block and set **Tax display** to **CGST and SGST**. The tax line becomes two lines at half your rate each, for example "CGST (9%)" and "SGST (9%)". The two amounts always add up to the document's tax: when the tax is an odd number of the smallest coin, CGST gets the extra one. The total is not changed.

**The preview.** The preview is the real PDF, drawn by the same code that draws your quotes and invoices, so what you see is what is printed. It updates as you change a setting. The client and the lines are sample data and are labelled that way ("Sample item 1", reference SAMPLE-001, and the note "Preview uses sample data. Your company details are real."). Your company name, address, tax number and bank details are your real ones, and only the ones you have filled in print.

**Save, Save as new and the default.**
- **Save** keeps your changes in this template. The line at the top says **Unsaved changes** or **All changes saved**. **Discard** throws away the changes you have not saved.
- **Save as new** keeps the template as it was and saves what is on the screen as a new template, then opens it.
- Tick **Use as default for quotes** (or **invoices**) so new documents of that type start from this template. There is one default per type. In the gallery, **Use as default** does the same, and **Stop using as default** (in the card's menu) goes back to the plain design.
- In the card's menu you can also **Rename** and **Delete** a template. **Duplicate** makes a copy.

**What happens to documents.** Using a template **copies its design into the document**. After that the document does not look at the template again. If you edit, rename or delete a template later, documents you already made keep the design they had. A new document starts from the template that is the default for its type (or the plain design when there is none).

**Choose a design for one document.** In a quote or invoice, the **Document design** box lists **Your templates** and **Starters**. Pick one to copy it into this document.
- **Customise this document** opens a large window with the same settings and the same preview. Choose **Apply to this document** to use the changes for this document only. Your saved templates stay as they are.
- **Reset to template** (it appears after you customised) replaces this document's design with the template again. It asks first, and the changes you made for this document are lost.
- A viewer sees which design the document uses but cannot change it.

**Who can do this.** Everyone who can open documents can look at the templates. Only owners and admins can create, change, rename, delete or set the default. Others see "You can look at templates here. Only owners and admins can create or change them."

**Limits.**
- You can keep up to **8 templates** in total (quotes and invoices together). At the limit Rook says "You can keep up to 8 templates. Delete one to add another."
- A name is up to 60 characters and must be different from your other templates of the same type.
- All templates are stored with your organization settings, which have a size limit. When you get close, a warning says "Your templates are close to the size limit": delete a template or shorten some text. A save that would go over the limit is refused with "Your templates are too large to save: delete a template or shorten text."

**What you cannot change.**
- The company name and details come from your organization profile, not from the template. You choose which details the header shows and how it looks (see **The company header**), but not the wording of the details themselves.
- There is no setting for a footer note.
- Starters cannot be edited or renamed. Customise one to make your own.

### Letters

Letters are written on the same templates. Open **Letters** and choose **Compose a letter**.

**Write a letter.**
- Choose a **Template**. Your own letter templates come first, grouped by letter type (offer, experience, warning and so on), then the built-in starters, including **Blank letter**. A template that is the default for its type is marked "(default)". To make a template for a type, open **Document templates**, choose **Letter** and set its **Letter type**.
- Choose who it is for: **Employee**, **Customer** or **Someone else** (type a name). Picking an employee fills in the name, designation, department and joining date. Picking a customer fills in the name and address. You can change any of them.
- Fill in the date, subject, reference (optional) and who signs. Some letter types ask for more: an offer asks for the role, salary, start date and currency, a promotion for the new role and effective date, a salary revision for the new salary and effective date, and an undertaking for the client, project and site.
- Edit the **Salutation** and the **Letter text** like a word processor. **Insert variable** adds a field such as the employee's name that is filled in for you. **Fields not filled in** lists the fields the letter uses that are still empty, so you can fill them in before you send it.
- Your changes belong to this letter only. The template itself is never changed.

**Check it.** The PDF on the right is the real letter: your letterhead or company header, fonts and page count. It redraws about a second after you stop typing. On a phone, switch between **Compose** and **Preview**.

**Download, share or save.**
- **Download PDF** and **Share** are always there. **Share** uses your phone's share sheet, or downloads the PDF and offers WhatsApp when the browser cannot share files.
- **Save to records** keeps the letter and its PDF in Rook. For an employee the PDF is also added to the employee's file. A customer or other recipient gets the letter in **Letters** only.
- A saved letter is listed in **Letters**, **History** with its type, recipient, subject and date. **Open in composer** shows it again with the text you saved. If the template it was written on has since been deleted, Rook says "The template used was deleted; your saved text is shown with the default layout" and keeps your text.
- If a save fails, your work stays on the screen so you can try again. Leaving the page with changes that are not saved asks first.

**Who can do what.** Owners, admins and members can write and save letters. Viewers can write, download and share, but **Save to records** is off for them and says why. Only owners and admins can **Update saved letter** (it replaces the letter and its PDF) or delete a saved letter; a member can save a changed letter as a new one. A cashier cannot open Letters.

**How long it is kept.** A saved letter stays until an owner or admin deletes it. Deleting a saved letter also deletes its PDF and cannot be undone.

## 9. Who can do what (roles)

You choose a role for each person in **Team & Accounts**. The table is the one in the API contract (`docs/retail-api-contract.md`, "Roles and the cashier"). "Yes" means allowed.

| Task | Owner | Admin | Member | Cashier | Viewer |
| :--- | :---: | :---: | :---: | :---: | :---: |
| See customers, accounts, statements, items, price lists, stock levels, sales | Yes | Yes | Yes | Yes | Yes |
| See cost price, stock value and margin | Yes | Yes | Yes | No (hidden) | No (hidden) |
| Export a list to CSV (Export button) | Yes | Yes | Yes | No | Yes (without cost columns) |
| Open Reports (aging, sales by, stock value, tax) | Yes | Yes | Yes | No | Yes (without cost and margin) |
| See the day's totals (Day close) | Yes | Yes | Yes | Today only | Yes |
| Close or reopen a day | Yes | Yes | No | No | No |
| Record a sale (credit or cash), take a payment | Yes | Yes | Yes | Yes (today's date only) | No |
| Record a return by lines | Yes | Yes | Yes | Yes (today's date only) | No |
| Record a return by amount alone | Yes | Yes | Only if stock is not tracked | No | No |
| Refund money (**Refund the customer now**, **Refund**) | Yes | Yes | No | No | No |
| Adjustments, void an entry | Yes | Yes | No | No | No |
| Previous balance | Yes | Yes | Yes | No | No |
| Set a customer's credit days and credit limit | Yes | Yes | No | No | No |
| Allow a sale over a customer's credit limit (policy Block) | Yes | Yes | No | No | No |
| Change the credit limit policy and the bill number prefixes | Yes | Yes | No | No | No |
| Add or edit customers, assign a price list | Yes | Yes | Yes | No | No |
| Import customers (with previous balances) | Yes | Yes | Yes | No | No |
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
| Create, edit or delete document templates (section 8) | Yes | Yes | No | No | No |
| Write, download and share a letter (Letters, section 8) | Yes | Yes | Yes | No | Yes |
| Save a letter to the records | Yes | Yes | Yes | No | No |
| Update or delete a saved letter | Yes | Yes | No | No | No |
| Add or remove team members | Yes | Yes (cashier, member and viewer only) | No | No | No |

A cashier also cannot use Team & Accounts, Settings, Projects, Invoices, Employees and similar screens. If a screen gives the message "Your organization role cannot perform this action", that role is not allowed to do it.

## 10. Questions and answers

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
The shop's day follows the organization timezone. An organization made before the timezone setting existed is on UTC. An owner or admin sets the right zone in **Settings > Organization Profile** (section 2, step 3).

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
Yes. Open **Customer accounts** and choose **Import customers**. You can bring your customers and what each one owes you today from a CSV or Excel file (see **Moving your existing customer book** in section 2). Items and prices can be imported from a spreadsheet too.

**19. Where is my aging report? Can I set a credit limit?**
Both are available. Open **Reports** > **Aging** (section 4) to see who owes you by how late it is. Credit limits are in **Credit limits** in section 3.

**20. I switched a module off. Did I lose my data?**
No. Switching a module off hides it. The data stays. Switching it on brings it back. You cannot switch off a module that another module needs (for example Customer accounts while Sales is on), and you cannot switch on Inventory without Price book.

**21. Is my data safe if a cashier makes a mistake?**
Nothing recorded is ever overwritten. A mistake is fixed by voiding it, and the voided entry stays visible on the statement with its reason.

## 11. Not available yet

These are not built. Do not plan around them.

- Thermal (receipt roll) printing. Receipts are PDF (A4 and A5).
- Profit and loss, or any report not listed under **Reports** in section 4.
- Reconciling the card, UPI or bank amounts with the actual bank statement. Day close compares what you count with what Rook expects; it does not read your bank.
- Choosing which bill a payment clears.
- Linking a return to the sale it came from.
- Archiving a customer. A customer with history can only be kept.
- More than one currency per shop for retail.
- Percentage-based price lists that follow the base price automatically. Lists hold fixed prices per item (the **Fill from base price** button is a one-time fill).
- More than one stock location.
- Sending statements or reminders automatically. Rook never sends anything on its own.
