# Business Health Tree

Financial dashboard for Mahaanandi Boutique & Uniform Orders.

## Current architecture

- Vanilla JavaScript modules (`app.js` + `core.js`)
- Firebase Firestore for the shared transaction ledger
- GitHub Pages deployment
- PapaParse for CSV and SheetJS for Excel imports

## Transaction sources

### Bank statements

Upload one bank statement at a time and select the account it belongs to. The importer supports standard `Date / Details / Debit / Credit` exports and Axis-style `Tran Date / Particulars / Debit / Credit / Balance / Category` exports. Existing bank categories are mapped to the approved category list.

### Ashok's spreadsheet

Select **Ashok's spreadsheet** in the import screen and upload the actual `.xlsx`/`.xls` workbook. The importer reads the two side-by-side sections headed **Material purchase** and **To you and staff**. It adds these as source-labelled records in the existing ledger; it does not create a separate cash account, cashbook balance, or opening balance.

If the dates are text such as `10-Nov` without a year, choose the correct year during import. Material purchases and uncertain payments remain under **Other** and are flagged for review. Payments described as going to Sunitha/Ashok are not automatically classified as transfers; matching opposite bank entries can be reviewed and confirmed.

A photograph or screenshot of the spreadsheet is not an importable workbook. Upload the original Excel file.

## Approved categories and accounting treatment

- Boutique Revenue / Boutique Cost: direct to Boutique.
- Uniform Revenue / Uniform Cost: direct to Uniform.
- Transport / Staff / Other: shared 50/50.
- Home: excluded from business profit and loss, but household outflows remain relevant to cash-flow analysis.
- Internal Transfer: excluded from revenue and expenses. Confirmed pairs are linked with a transfer ID and retained as two source records.

Transactions marked `needs_review` remain visible in the ledger but are excluded from profit/loss calculations until their category is confirmed. Changing the category in the ledger clears the review flag.

## Duplicate and transfer controls

- Exact duplicate rows are skipped before saving.
- Similar same-amount/date rows are flagged as possible duplicates; they are not imported unless **Keep** is selected.
- Cross-source matches between Ashok's sheet and bank records receive extra duplicate scrutiny.
- Possible internal transfers are suggested using opposite-signed amounts, different sources, and dates within three days. Confirming a pair marks both sides as Internal Transfer and links them.

## Data safety and deployment notes

The app does not delete or reset existing Firestore collections. Historical category migration is idempotent and updates only category-related fields on existing transaction documents. The app's existing client-side password gate is not secure authentication; before using this for sensitive financial data on a public deployment, enforce Firebase Authentication and restrictive Firestore Security Rules. The Firebase web config is public by design and must be protected by Firestore rules, not by hiding it in JavaScript.

Keep a Firestore export/backup before deploying changes to the live site.

## Ledger maintenance

The ledger supports category correction, editing date/description/amount, and deleting a transaction. Records awaiting a decision show a Review marker and are excluded from business profit/loss until a category is chosen. The Manual Entry page also stores an opening cash balance in `app_settings/cash_balance`; this is for the existing Cash account only and is unrelated to Ashok's spreadsheet import.
