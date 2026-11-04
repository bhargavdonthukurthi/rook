import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
type LetterPayload = {
  employee_id?: number;
  candidate_name: string;
  letter_type: string;
  issue_date: string;
  subject: string;
  signatory_name: string;
  signatory_title: string;
  details: string;
  meta_json: Record<string, unknown>;
};
import { letterSchema } from "../features/letters/model";
const path = (c: RequestContext, id?: number) =>
  `${orgPath(c)}/letters${id === undefined ? "" : `/${id}`}`;
export const lettersApi = {
  list: (a: ApiClient, c: RequestContext, signal?: AbortSignal) =>
    a.request(path(c), { context: c, signal, schema: z.array(letterSchema) }),
  archive: (
    a: ApiClient,
    c: RequestContext,
    metadata: LetterPayload,
    pdf: Blob,
    filename: string,
  ) => {
    const body = new FormData();
    body.append("metadata", JSON.stringify(metadata));
    body.append("file", pdf, filename);
    return a.request(path(c), {
      context: c,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: letterSchema,
      refresh: false,
    });
  },
  download: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    signal?: AbortSignal,
  ) =>
    a.request(`${path(c, id)}/pdf`, { context: c, signal, response: "blob" }),
  remove: (a: ApiClient, c: RequestContext, id: number) =>
    a.request(path(c, id), {
      context: c,
      method: "DELETE",
      response: "void",
      refresh: false,
    }),
};
