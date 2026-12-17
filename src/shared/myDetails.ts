import { z } from 'zod';

/** My details: what the user lets Keo Agents put into forms (kept only on their computer). */
const text = (max: number) => z.string().trim().max(max).default('');

export const WorkItem = z.object({ title: text(120), company: text(120), from: text(20), to: text(20), details: text(1500) }).strict();
export const SchoolItem = z.object({ course: text(160), school: text(160), from: text(20), to: text(20) }).strict();
export const ExtraItem = z.object({ label: text(60), value: text(500) }).strict();

export const MyDetailsSchema = z
  .object({
    fullName: text(120),
    preferredName: text(60),
    email: text(200),
    phone: text(40),
    address: z.object({ line1: text(160), line2: text(160), city: text(80), region: text(80), postcode: text(20), country: text(80) }).strict().default({ line1: '', line2: '', city: '', region: '', postcode: '', country: '' }),
    headline: text(160),
    summary: text(2000),
    links: z.array(z.object({ label: text(40), url: text(300) }).strict()).max(10).default([]),
    work: z.array(WorkItem).max(15).default([]),
    education: z.array(SchoolItem).max(10).default([]),
    skills: text(1000),
    /** Files on this computer: a CV and a cover letter to upload when a form asks. */
    cvFile: text(1000),
    coverLetterFile: text(1000),
    /** Anything else forms often ask (notice period, right to work, salary hopes…). */
    extra: z.array(ExtraItem).max(20).default([]),
    updatedAt: z.string().default(''),
  })
  .strict();
export type MyDetails = z.infer<typeof MyDetailsSchema>;

export const emptyDetails = (): MyDetails => MyDetailsSchema.parse({});
