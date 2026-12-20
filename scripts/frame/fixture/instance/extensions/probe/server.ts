import type { NapExtension } from "../../../../../../nap.extension.ts";

/**
 * The browser suites' extension (NAP_TEST_EXTENSIONS): says what Nap told it, and answers
 * "locked" for revenue without the revenue group, as the deployments' data extensions do.
 */
export default {
  summary: "Test probe",
  async handle(_request, context) {
    if (context.path === "revenue" && !context.viewer.groups.includes("revenue")) {
      return Response.json(
        { error: "Revenue is only for the revenue group.", locked: "revenue" },
        { status: 403 },
      );
    }
    return Response.json({ sealed: context.sealed, groups: context.viewer.groups });
  },
} satisfies NapExtension;
