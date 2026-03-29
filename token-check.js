const token = "EAAQavpRvt88BRNVhmWVLE0b14DneXovvlQvIesZBJlDezJbGYc2DeTUZB7kUl1Ip05Ribm5wfIStGusgw0Bz9NfrZCLXSyptd07a27nVHdTWY4Mm2uObs8lF9qvcWycScMDQGhSppkBoAZCyHBzxuH7GP0k5WjUZC4R8BxE11rPrsewkVIzNCSUMNs2Q0GazcZC9u9XZAuZCHr3lVMkyoyq1gRGtML317AZANBeAgRAC5HQWUnoxJ7igdWw3XbEPlehxfQhkzkZARB07ZAq";
const pageId = "1077088872149489";
const base = "https://graph.facebook.com/v19.0";

const calls = [
  ["me", `${base}/me?fields=id,name&access_token=${encodeURIComponent(token)}`],
  ["page", `${base}/${pageId}?fields=id,name&access_token=${encodeURIComponent(token)}`],
  ["posts", `${base}/${pageId}/posts?limit=1&access_token=${encodeURIComponent(token)}`],
  ["feed", `${base}/${pageId}/feed?limit=1&access_token=${encodeURIComponent(token)}`],
  ["accounts", `${base}/me/accounts?fields=id,name,access_token,tasks&access_token=${encodeURIComponent(token)}`]
];

(async () => {
  for (const [name, url] of calls) {
    const response = await fetch(url);
    const text = await response.text();
    console.log(`--- ${name} ---`);
    console.log(`status: ${response.status}`);
    console.log(text);
  }
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
