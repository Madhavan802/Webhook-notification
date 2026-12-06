export const dashboardHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="dark">
    <title>Webhook Notification Hub</title>
    <style>
      :root { color-scheme: dark; font-family: Inter, ui-sans-serif, system-ui, sans-serif; background: #0b1020; color: #e7ecf5; }
      * { box-sizing: border-box; }
      body { margin: 0; min-height: 100vh; background: radial-gradient(ellipse at 10% 0%, #14203b 0, #0b1020 48%); }
      main { width: min(1120px, calc(100% - 36px)); margin: 0 auto; padding: 48px 0; }
      header { display: flex; justify-content: space-between; align-items: flex-start; gap: 20px; margin-bottom: 30px; }
      h1 { margin: 0; font-size: clamp(26px, 4vw, 36px); letter-spacing: -.04em; }
      .subtitle { color: #9aa8be; margin: 9px 0 0; }
      button { color: #edf4ff; background: #23375a; border: 1px solid #3b5278; border-radius: 9px; padding: 10px 14px; cursor: pointer; font: inherit; }
      button:hover { background: #304a73; }
      .summary { display: flex; gap: 10px; align-items: center; margin-bottom: 14px; color: #9aa8be; font-size: 13px; }
      .panel { border: 1px solid #26334b; border-radius: 14px; overflow: hidden; background: #10182a; box-shadow: 0 16px 50px #0002; }
      .table-wrap { overflow-x: auto; }
      table { width: 100%; border-collapse: collapse; min-width: 760px; text-align: left; }
      th, td { padding: 15px 17px; border-bottom: 1px solid #202b40; vertical-align: top; }
      th { color: #8998b0; font-size: 11px; text-transform: uppercase; letter-spacing: .1em; background: #131d31; }
      td { font-size: 13px; }
      tr:last-child td { border-bottom: 0; }
      .event { font-weight: 650; color: #eef4ff; }
      .muted { color: #91a0b7; font-size: 12px; margin-top: 5px; }
      .status { display: inline-block; border-radius: 99px; padding: 5px 9px; text-transform: capitalize; font-size: 11px; background: #263248; color: #c9d4e5; }
      .status.success { background: #12392e; color: #74dfb4; }
      .status.failed { background: #48232c; color: #ff9aa6; }
      .status.processing, .status.retrying { background: #44351a; color: #f3cb78; }
      .empty, .error { padding: 34px 18px; text-align: center; color: #9aa8be; }
      .error { color: #ff9aa6; }
      .payload { margin-top: 9px; }
      .payload summary { color: #91a0b7; cursor: pointer; font-size: 12px; }
      pre { max-width: 480px; max-height: 220px; overflow: auto; color: #bdc9dc; white-space: pre-wrap; word-break: break-word; font-size: 11px; }
      .retry { padding: 7px 10px; font-size: 12px; }
      @media (max-width: 600px) { main { padding-top: 30px; } header { align-items: center; } }
    </style>
  </head>
  <body>
    <main>
      <header>
        <div>
          <h1>Webhook Notification Hub</h1>
          <p class="subtitle">GitHub delivery activity and notification status</p>
        </div>
        <button id="refresh" type="button">Refresh</button>
      </header>
      <div class="summary" id="summary">Loading events…</div>
      <section class="panel">
        <div class="table-wrap">
          <table>
            <thead><tr><th>Event</th><th>Status</th><th>Attempts</th><th>Received</th><th>Action</th></tr></thead>
            <tbody id="events"></tbody>
          </table>
        </div>
        <div id="message" class="empty" hidden></div>
      </section>
    </main>
    <script>
      const tokenKey = "webhook-hub-admin-token";
      const eventsNode = document.getElementById("events");
      const summaryNode = document.getElementById("summary");
      const messageNode = document.getElementById("message");

      function getToken() {
        let token = sessionStorage.getItem(tokenKey);
        if (!token) {
          token = window.prompt("Enter the dashboard API token");
          if (token) sessionStorage.setItem(tokenKey, token);
        }
        return token;
      }

      function makeCell(text, className) {
        const cell = document.createElement("td");
        if (className) cell.className = className;
        cell.textContent = text;
        return cell;
      }

      function makeRow(event) {
        const row = document.createElement("tr");
        const eventCell = document.createElement("td");
        const title = document.createElement("div");
        title.className = "event";
        title.textContent = event.eventType + (event.payload.action ? " · " + event.payload.action : "");
        eventCell.append(title);
        const repository = event.payload.repository && event.payload.repository.full_name;
        const sender = event.payload.sender && event.payload.sender.login;
        const context = document.createElement("div");
        context.className = "muted";
        context.textContent = [repository, sender].filter(Boolean).join(" · ") || event.deliveryId;
        eventCell.append(context);
        const payload = document.createElement("details");
        payload.className = "payload";
        const summary = document.createElement("summary");
        summary.textContent = "Payload";
        const pre = document.createElement("pre");
        pre.textContent = JSON.stringify(event.payload, null, 2);
        payload.append(summary, pre);
        eventCell.append(payload);
        row.append(eventCell);

        const statusCell = document.createElement("td");
        const badge = document.createElement("span");
        badge.className = "status " + event.status;
        badge.textContent = event.status;
        statusCell.append(badge);
        if (event.error) {
          const error = document.createElement("div");
          error.className = "muted";
          error.textContent = event.error;
          statusCell.append(error);
        }
        row.append(statusCell);
        row.append(makeCell(String(event.attempts)));
        row.append(makeCell(new Date(event.createdAt).toLocaleString()));

        const actionCell = document.createElement("td");
        if (event.status === "failed") {
          const retry = document.createElement("button");
          retry.className = "retry";
          retry.type = "button";
          retry.textContent = "Retry";
          retry.addEventListener("click", () => retryEvent(event.id, retry));
          actionCell.append(retry);
        } else {
          actionCell.textContent = "—";
        }
        row.append(actionCell);
        return row;
      }

      async function loadEvents() {
        messageNode.hidden = true;
        eventsNode.replaceChildren();
        const token = getToken();
        if (!token) {
          summaryNode.textContent = "Dashboard token required";
          return;
        }
        try {
          const response = await fetch("/api/events", {
            headers: { authorization: "Bearer " + token }
          });
          if (response.status === 401) {
            sessionStorage.removeItem(tokenKey);
            throw new Error("Invalid dashboard token");
          }
          if (!response.ok) throw new Error("Unable to load events (" + response.status + ")");
          const events = await response.json();
          summaryNode.textContent = events.length + " recent event" + (events.length === 1 ? "" : "s");
          if (events.length === 0) {
            messageNode.textContent = "No webhook events received yet.";
            messageNode.hidden = false;
            return;
          }
          events.forEach(event => eventsNode.append(makeRow(event)));
        } catch (error) {
          summaryNode.textContent = "Could not load events";
          messageNode.textContent = error.message;
          messageNode.className = "error";
          messageNode.hidden = false;
        }
      }

      async function retryEvent(eventId, button) {
        const token = getToken();
        if (!token) return;
        button.disabled = true;
        try {
          const response = await fetch("/api/events/" + encodeURIComponent(eventId) + "/retry", {
            method: "POST",
            headers: { authorization: "Bearer " + token }
          });
          if (!response.ok) throw new Error("Retry failed (" + response.status + ")");
          await loadEvents();
        } catch (error) {
          window.alert(error.message);
          button.disabled = false;
        }
      }

      document.getElementById("refresh").addEventListener("click", loadEvents);
      loadEvents();
      window.setInterval(loadEvents, 10000);
    </script>
  </body>
</html>`;
