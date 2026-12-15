# Scenering Marketer

An original browser-based prototype for organizing brands and preparing video promotions. The brand list starts empty. Create a brand, enter its YouTube and TikTok channel URLs, and click Save channels. Saving stays on the setup screen; click a saved channel only when ready to choose a video. Then select social destinations and review suggested post text. Social account and Page names and URLs are stored as unverified reminders; they are not connected accounts. Each brand can have its own templates, and reviewed drafts can be saved per video. Use Copy post and Open destination to post manually.

## Run the app

Run `npm install` followed by `npm start` and open the local address shown in the terminal. The Node server is required for AI generation and the video-fetching routes. Brand, channel and video data is saved in the current browser's local storage. Clearing browser data removes it.

## Gemini API key

Open **Settings** at the top of the app, paste your Gemini API key, and click **Save API key**. You can replace or remove it there. Saving does not check the key; try generating a post to test it. The key is stored in browser local storage, separate from brand backups, and is sent in a request header to this app's backend when generating content. The backend uses it for that request and does not save it; it then calls Gemini. Use HTTPS (or localhost) for the app. Browser local storage is not a password vault: anyone with access to the browser profile or scripts running in the app can potentially read the key. The extension and regular web app have separate storage, so set the key in the one you use. A server-side `GEMINI_API_KEY` remains an optional fallback when no browser key is configured. Never commit a real key or put it in a URL.

Run `node --test tests/gemini-settings.test.mjs` to check the API key request handling without making a Gemini call.

## Import videos from your browser

1. In a brand’s Social accounts screen, click **Download browser extension** and choose a parent folder. On browsers that support the folder picker, the app creates a new `Scenering-Marketer-Extension` folder containing the six unpacked files; it does not overwrite an existing folder. Folder access may be unavailable in an embedded preview. If so, use **Manual setup instructions** or get this repository onto your computer, for example with `git clone https://github.com/hjvhorlick/Scenering-Marketer.git`, and use its `extension` folder. No ZIP is required. In Edge open `edge://extensions`, or in Chrome open `chrome://extensions`. Enable **Developer mode**, choose **Load unpacked**, and select the extension folder. After editing the root app files, run `python3 build_extension.py` to synchronize them before reloading the extension on the extensions page.
2. Open a YouTube or TikTok channel or individual video. Scroll until the videos you want are visible, then click the Scenering Marketer extension and **Import visible videos**.
3. In the extension's app screen, choose the correct brand and confirm import. If you have not created a brand in the extension app yet, create one first; the pending import will wait. Save the corresponding channel URL if you have not done so already. Imported video links are available under that channel. Only titles and links visible on the current page are collected; descriptions are available only when exposed by the current video page. Some video cards may not be detected. You can add links manually.

The extension accesses a page only when explicitly invoked, through `activeTab` and `scripting`, and stores imported information temporarily until the import screen opens. It does not read saved browser passwords. The extension's data is separate from the regular website's data because browser storage is isolated by origin; set up brands in the extension app for extension imports. Platform layout changes or login/security checks may prevent importing.

## Facebook Page selection (experimental)

In the installed extension, open Scenering Marketer and create your brand there. Click the extension icon and choose **Open Facebook Pages**. Log in to Facebook in your browser if needed and open your Pages list. When the list is visible, click the extension icon and **Find visible Facebook Pages**. Review the detected names and addresses, explicitly select the correct brand and Page, and save. This is an experimental scan of links visible in the page, not a verified list of Pages you administer; Facebook layout, language, permissions and security challenges can prevent it working. Check every suggestion. It has not yet been tested on a live Facebook account. Your browser handles your credentials; the extension does not read saved passwords. It does not post anything. If you choose a Page and confirm, the app saves the chosen link for that brand. It tries to close the Facebook Pages tab only if this extension opened and scanned that same tab during this browser session and it is still on a Facebook Pages URL; otherwise it leaves the tab open. A visible page link is not proof that you are logged in or can administer the Page.

## Important limitations

Automatic social login, browser profile selection, verifying or switching a Facebook Page, automatic publishing, fetching entire channels, and account connection are **not implemented**. The experimental Facebook Page scanner only proposes unverified visible links for the user to review. The Publish button is deliberately disabled. The browser cannot disclose its saved passwords or account chooser to this app. When platform automation is added it must verify the destination and ask for approval, stop for login or security challenges, and handle errors safely. Templates can be edited per brand, and social draft edits are saved locally when you select Save review. Copying uses the browser clipboard and may require a secure context (HTTPS or localhost) and permission. Instagram normally requires an image and a maintained bio link. The app cannot guarantee that any platform permits or supports automated posting.

## Rights

The previous BrightBean import was removed. This prototype contains original project code rather than BrightBean or Blog2Social source. See `LICENSE`. This is not legal advice; platform names and trademarks belong to their owners. Check platform terms and future dependencies before distribution or sale.
