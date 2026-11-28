import { z } from "zod";
import { SubscriptionsValidationMessages as M } from "../../messages/subscriptions/messages.js";
import { subscriptionInvoiceUploadFieldsSchema } from "./schemas.js";

export const subscriptionInvoiceImportRowSchema = z
  .object({
    invoiceId: z
      .number({ error: (iss) => (iss.input === undefined ? M.INVOICE_IMPORT_INVOICE_ID_REQUIRED : M.INVOICE_IMPORT_INVOICE_ID_INVALID) })
      .int(M.INVOICE_IMPORT_INVOICE_ID_INVALID)
      .positive(M.INVOICE_IMPORT_INVOICE_ID_INVALID),
    bidderId: z
      .number({ error: (iss) => (iss.input === undefined ? M.INVOICE_IMPORT_BIDDER_ID_REQUIRED : M.INVOICE_IMPORT_BIDDER_ID_INVALID) })
      .int(M.INVOICE_IMPORT_BIDDER_ID_INVALID)
      .positive(M.INVOICE_IMPORT_BIDDER_ID_INVALID),
    invoiceNo: subscriptionInvoiceUploadFieldsSchema.shape.invoiceNumber,
    invoiceDate: subscriptionInvoiceUploadFieldsSchema.shape.invoiceDate,
    invoicePdfFilename: z
      .string({ error: M.INVOICE_IMPORT_PDF_FILENAME_REQUIRED })
      .trim()
      .min(1, M.INVOICE_IMPORT_PDF_FILENAME_REQUIRED),
  });

export type SubscriptionInvoiceImportRowInput = z.infer<
  typeof subscriptionInvoiceImportRowSchema
>;
