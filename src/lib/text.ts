import { z } from "zod";

/** Text from outside. Postgres cannot store a null character, so it is refused here and not by a crash later. */
export const text = (max: number) => z.string().trim().max(max).regex(/^[^\0]*$/);
