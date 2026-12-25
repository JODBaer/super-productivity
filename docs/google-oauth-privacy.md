# Privacy: Google sign-in in this fork

This page covers the Google OAuth client "Super Productivity" that this fork
(github.com/JODBaer/super-productivity) ships for the Google Tasks provider.

- **What is accessed:** your Google Tasks (`https://www.googleapis.com/auth/tasks`),
  only after you click "Connect Google Account" in the Google Tasks provider.
- **Where the data goes:** the Super Productivity app on your device talks to
  Google directly. No server of this project receives, stores or forwards your
  tasks, tokens or account details.
- **What is stored:** the sign-in token and the tasks you import stay in the
  app's local data on your device, and in your own sync target if you turn on
  sync.
- **No tracking:** the app has no analytics, tracking or telemetry, and Google
  user data is not sold, shared or used for advertising.
- **Revoking access:** remove the provider in the app, or revoke "Super
  Productivity" at https://myaccount.google.com/permissions.

Use of Google user data follows the
[Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy),
including the Limited Use requirements.

Contact: open an issue at https://github.com/JODBaer/super-productivity/issues.
