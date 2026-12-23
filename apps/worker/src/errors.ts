import { startErrors } from "@relay/errors/node";

/* First import of index.ts: from here on, errors are reported, the ones while loading included. */
startErrors({ service: "worker" });
