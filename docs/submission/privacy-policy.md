# IncidentBridge AI: Privacy Policy

_Last updated: 11 December 2026_

IncidentBridge AI ("the app") is an Atlassian Forge app for Jira. It was built for the Atlassian Codegeist 2026 hackathon. This policy explains what data the app handles and where it is kept.

## 1. Where data is stored
The app runs entirely on Atlassian's Forge platform. Everything it stores is kept in **Forge hosted storage**, on Atlassian's infrastructure, within the Jira site where the app is installed. The app has **no external servers and no database of its own**, and it makes **no outbound calls to services outside Atlassian**.

## 2. What data the app stores
- **Atlassian account IDs** of users who act in the app. These appear in role assignments, incident commanders, approvals, service owners and audit records. The app doesn't store names, email addresses or passwords. Display names are looked up from Jira when a page is shown.
- **Operational data you enter or send to the app**, for example:
  - incidents, evidence, releases and mitigation proposals;
  - recovery checks, postmortems;
  - the app's configuration (services, teams, policies and roles).
- **An audit trail** of actions taken in the app, including refused actions, with the acting account ID and a timestamp.
- **Event data** sent to the app's signed web trigger by the site's own monitoring or CI/CD tools, if a site administrator configures this.

Text supplied by users or tools is stored as data. The app automatically redacts likely secrets, such as tokens and passwords.

## 3. How the data is used
The data is used only to provide the app's features inside the same Jira site, for example:
- coordinating incidents;
- creating and syncing Jira issues;
- checking approval rules;
- verifying recovery;
- reporting reliability metrics;
- answering questions through the app's read-only Rovo agent.

The app doesn't sell, share, or transfer data to third parties. It doesn't use data for advertising or for training AI models.

## 4. Atlassian services the app uses
- **Jira REST API:** to create and update Jira issues and read user display names, with the permissions shown at installation.
- **Atlassian Teamwork Graph:** read-only, as the current user, to show linked pull requests and deployments.
- **Atlassian Rovo:** the app's agent reads the app's data through read-only actions. Rovo is governed by Atlassian's own terms and privacy policy.

## 5. Retention and deletion
Data stays in the site's Forge storage while the app is installed. When the app is uninstalled, Atlassian deletes the app's stored data under its [Forge hosted storage data lifecycle](https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/). A site administrator can also remove role assignments in the app at any time. Demo data created by the app's demo scenarios is clearly labelled as simulated.

## 6. Security
Access to the data is controlled by Atlassian Forge and by the app's role checks, which the server enforces on every action. The app's AI agent can't approve, change or delete anything.

## 7. Contact
Questions about this policy: **wajeehamushtaq1@gmail.com**.

## 8. Changes
If this policy changes, the "Last updated" date above will change.
