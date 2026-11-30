export const stagingHttpCanaryRuntime =
  process.env.GCLOUD_PROJECT === 'ski-school-staging'
    ? { serviceAccount: 'carve-functions-runtime@ski-school-staging.iam.gserviceaccount.com' }
    : {};
