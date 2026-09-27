import { z } from "zod";

/** A provider base URL must not carry credentials or request-specific data. */
export const credentialBaseUrlSchema = z.url().refine((value) => {
  const url = new URL(value);
  return (
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === ""
  );
}, "baseUrl must be a credential-free HTTPS URL without query or fragment");
