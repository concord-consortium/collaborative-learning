# CLUE Offline Scripts

## Local Setup

For most scripts here you'll need Firebase credentials. You can get this by going to
<https://console.firebase.google.com/u/0/project/collaborative-learning-ec215/settings/serviceaccounts/adminsdk>

From that page if you click "Generate a new private key", it will download a json file. Move it to the scripts folder as `serviceAccountKey.production.json`, and copy it to `serviceAccountKey.json`, the file scripts read.

That key is for production. Get a key for staging the same way from
<https://console.firebase.google.com/u/0/project/collaborative-learning-staging/settings/serviceaccounts/adminsdk>.
Keep each project's key in its own named file in the scripts folder,
`serviceAccountKey.production.json` and `serviceAccountKey.staging.json` (`.gitignore` matches
them), so that copying one over `serviceAccountKey.json` never destroys the only copy of a key.

Scripts read `serviceAccountKey.json`, with no way to name another file. To run one against the
other project, copy that project's named file over `serviceAccountKey.json`, check its
`project_id` in the same command, right before the run, and put the usual key back in a `trap`,
so it happens even if the run fails. From the repository root, for a staging run when production
is the usual key:

```bash
(
  trap 'cp scripts/serviceAccountKey.production.json scripts/serviceAccountKey.json' EXIT
  cp scripts/serviceAccountKey.staging.json scripts/serviceAccountKey.json
  [ "$(jq -r .project_id scripts/serviceAccountKey.json)" = collaborative-learning-staging ] &&
    npx --prefix scripts tsx scripts/<script filename> <options>
)
```

While another project's key is in place, run nothing else from that checkout: every script would
use that key.

Install the scripts' dependencies first with `npm ci` in this directory (or
`npm --prefix scripts ci` from the repository root). Most scripts can be run from this directory
using `npx tsx <script filename>`. The release scripts below are run from the repository root as
`npx --prefix scripts tsx scripts/<script filename>`, which is how the release skill runs them.

## Where script output and throwaway scripts go

Both directories are gitignored, because what lands in them usually names real classes, users and
documents:

- **`scripts/output/`** is where committed scripts write their reports.
- **`scripts/local/`** is for one-off investigation scripts you don't mean to commit, and whatever they
  write. Put a throwaway script here rather than giving it a special name elsewhere.

## Checking which version is deployed

`deployed-version.ts` reports which CLUE version production (`index.html`) and staging
(`staging.html`) are serving. It needs no credentials:

```shell
npx --prefix scripts tsx scripts/deployed-version.ts           # text report
npx --prefix scripts tsx scripts/deployed-version.ts --json    # machine-readable report
```

For each page a release deploys (the app, `editor/`, `authoring/` and `authoring-iframe/`) it
compares three things that should agree: the `version/<tag>/` folder the page loads from, the
`appVersion` compiled into the bundle (the "CLUE v…" shown in the app), and the git sha and tag
compiled into the bundle from `version.json`. It also checks that sha against what the tag points
to in your local repo, so run `git fetch --tags` first. It exits non-zero if anything disagrees.

## Deploy timing

`check-deploy-timing.ts` is the `Deploy Timing` PR check, and `release-deploy-report.ts` rolls up
the Deploy timing callouts of every PR in a release. See "Deploy timing" in
[docs/deploy.md](../docs/deploy.md) for what they read, and each script's header for its options.

## Migration scripts

New scripts that change data in Firestore or the Realtime Database go in `migrations/`.
[migrations/README.md](migrations/README.md) says how to write, run and record one, and
[migrations/runs.md](migrations/runs.md) lists the runs that wrote data.

## Running scripts that connect with the portal

You need to first get the portal admin api token.

In 1Password you can find it in the Developer Admin vault under a "Learn Portal admin api user" entry.

If the 1Password entry is out of date. You can also get it this way:
You can follow these steps to get a console in the portal:
<https://docs.google.com/document/d/1dmAV4ojzwau2C-TANvoxw9jAnUN2F5FdOSSy6f42H84/edit#heading=h.l053izhapf0l>
Then look for the admin api user:
`api_user = User.where(:login => "admin_api_user").first`
`api_user.access_grants.first.access_token`

This api user was probably created by this rake task: <https://github.com/concord-consortium/rigse/blob/97a4bf3a2a911f88424b502361ae8dafd71d9823/rails/lib/tasks/api.rake#L18>

This access token should be stored in a /scripts/.env file with:

```shell
PORTAL_ACCESS_TOKEN=[token]
```

The staging portal (<https://learn.portal.staging.concord.org>) has its own admin api user,
whose token is stored separately. Get it the same way, from the staging portal, and add it
alongside the production one:

```shell
PORTAL_STAGING_ACCESS_TOKEN=[token]
```

Note this admin api user is not your own portal account. It is not a teacher or a student, so
endpoints that answer "the current user's own things" — `GET /api/v1/classes/mine`, for
instance — return 403. That is the token working correctly, not a broken token. Fetch classes
by id instead.

### Pointing a portal at a new release

`update-portal-release.ts` moves a portal's CLUE settings to a release. It adds the release's
`version/<tag>/` and `branch/<vX.Y.x>/` folders to the redirect URIs of the `clue` OAuth client,
then moves each external report and external activity you name from whatever release it points
at to this one, rewriting the version and release-branch names in its URL and name:

```shell
npx --prefix scripts tsx scripts/update-portal-release.ts --tag v7.6.0 --dry-run
npx --prefix scripts tsx scripts/update-portal-release.ts --tag v7.6.0 --report-id 10 --report-id 77 --activity-id 594
```

It targets the staging portal unless `--portal` says otherwise. On staging, when no `--report-id`
or `--activity-id` is given, it moves report 10 ("CLUE (test)"), so the first example above
includes it. It reads and checks every record before writing anything, and refuses to move a record
whose URL isn't a CLUE release on the `--clue-base` site, or to move one back to an older release.
Re-running is safe.

## Running on Google Cloud Virtual Machine

It can be useful to offload the running of scripts to a virtual machine in Google Cloud. They will usually run faster there.

1. Log in to Google Cloud at <https://cloud.google.com/> and go to the Console.

2. Click the Compute Engine option, then click "Create Instance".

3. Select the Marketplace option and search for "nodejs". Select the Free filter, then choose Node.js - Google Click to Deploy, and click the Launch button.

4. Name the instance, set the Zone value to match the Firestore instance's zone (currently `us-central1` for collaborative-learning), and then set Series to "E2" and Machine Type to "e2-standard-8", then click the Deploy button.

5. Uncheck the "Allow HTTP traffic from the internet" option, this server is just for running scripts that connect to firebase services, there shouldn't be a reason to allow access to the server from the internet.

6. With the VM running, SSH into it. You can SSH via a web browser window from the VM console by selecting SSH > Open in browser window.

7. Once you're connected, git clone the repo: `git clone https://github.com/concord-consortium/collaborative-learning.git && cd collaborative-learning`

8. npm install the dependencies
    ```
    npm install
   ```

9. Manually add the `serviceAccountKey.json` file to the /scripts folder so you can access Firebase. If using the SSH via a web browser option, there is an upload button you can use to upload the file. It will be added to the home folder of the current user. So you need to move it from there into the scripts folder.

10. Run scripts, e.g., `node --loader ts-node/esm update-supports-images.ts`

11. You can make edits locally and push up branches that you pull down on the server. Or you can use `nano` to edit files. You could also install a different local editor. It should also be possible to setup a VSCode server so you can run vscode locally and remotely connect to the server.

## Possible Better Alternative

It hasn't been tried, but it might be even better to use google cloud shell to run VSCode:
- <https://medium.com/google-cloud/how-to-run-visual-studio-code-in-google-cloud-shell-354d125d5748>

The downside of doing that (I think) is any plugins you have in your local VSCode will have to be re-installed.
It should also be possible to connect your local VSCode to the code-server described above. But I'm not sure if CloudShell will allow the external connection that your local VSCode will need.
