/**
 * RescuePages.h: the pages a bulb in rescue mode shows, at
 * http://192.168.4.1/ on its own Wi-Fi (SceneMachineKaufBulb.ino).
 *
 * Plain HTML in our example pages' dark look, all in the page itself: the
 * bulb's Wi-Fi has no internet, so nothing can come from elsewhere. A page
 * is RESCUE_TOP, one body (the form, done or failed), RESCUE_HELP on all
 * but done, and RESCUE_BOTTOM. %NAME%, %FIRMWARE% and %WHY% are filled in
 * when a page is sent. One line of script: choosing a file starts the
 * upload, and the button says so (without script, an Upload button shows).
 */

#pragma once

#include <Arduino.h>

// The top of every page: its look, the logo and the title.
static const char RESCUE_TOP[] PROGMEM = R"html(<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Scene Machine &middot; Kauf Bulb Rescue Mode</title>
<style>
:root{--bg:#141311;--surface:#1d1c1a;--fg:#ece9e4;--muted:#a09a91;
--line:#34312d;--accent:#f0705a;--accent-fg:#1d1b18;--good:#4ac26b;
--bad:#ff8a80;color-scheme:dark}
*{box-sizing:border-box}
body{margin:0 auto;max-width:560px;padding:24px 16px 32px;
background:var(--bg);color:var(--fg);
font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{display:flex;align-items:center;gap:12px;margin-bottom:20px}
header svg{width:32px;height:32px;flex:none}
h1{font-size:20px;line-height:1.3;margin:0}
h1 small{display:block;font-size:inherit;font-weight:normal}
h2{font-size:20px;margin:0 0 8px}
#done h2{color:var(--good)}#failed h2{color:var(--bad)}
section{background:var(--surface);border:1px solid var(--line);
border-radius:10px;padding:16px;margin-bottom:12px}
section>:first-child{margin-top:0}section>:last-child{margin-bottom:0}
label{display:inline-block;font-weight:600;padding:8px 18px;
border-radius:8px;background:var(--accent);color:var(--accent-fg);
cursor:pointer}
input{display:none}
aside,footer{color:var(--muted);font-size:14px}
aside h2{color:var(--fg);margin-top:36px}
aside b{color:var(--fg);font-weight:normal}
a{color:var(--accent)}
</style></head><body>
<header><svg viewBox="0 0 64 64" aria-hidden="true"><g fill="#f0705a">
<path fill-rule="evenodd" d="M32 0.6a31.4 31.4 0 1 0 0.01 0zM32 3.2a28.8 28.8 0 1 1 -0.01 0z"/>
<path d="M23.8 17.6 L45 14 L45 41 L42 41 L42 22.4 L26.9 25.4 L26.9 45 L23.8 45 Z"/>
<ellipse cx="20.6" cy="44.4" rx="6.6" ry="5.1" transform="rotate(-18 20.6 44.4)"/>
<ellipse cx="39" cy="40.8" rx="6.4" ry="5.1" transform="rotate(-18 39 40.8)"/>
</g></svg><h1>Scene Machine <small>Kauf Bulb Rescue Mode</small></h1>
</header>
)html";

// The page itself: the file chooser. Why does the script change only the
// span? Setting the label's text would take the input out of the form.
static const char RESCUE_FORM[] PROGMEM = R"html(<section id="form">
<p>This bulb is in rescue mode, so you can update its firmware.</p>
<form method="POST" action="/update" enctype="multipart/form-data">
<label><span>Choose firmware file</span>
<input type="file" name="firmware" accept=".bin,.gz"
onchange="this.form.submit();this.previousElementSibling.textContent='Uploading... (takes a few seconds)';this.parentNode.style.opacity=.6">
</label>
<noscript><button>Upload</button></noscript>
</form>
</section>
)html";

// After a good upload, as the bulb restarts.
static const char RESCUE_DONE[] PROGMEM = R"html(<section id="done">
<h2>Success! Firmware uploaded.</h2>
<p>The bulb is restarting now. In a few seconds it will light up, and this
Wi-Fi network will disappear. That's expected.</p>
<p>You can close this page. Your freshly-flashed bulb will soon be ready
for pairing!</p>
</section>
)html";

// After an upload that failed.
static const char RESCUE_FAILED[] PROGMEM = R"html(<section id="failed">
<h2>That didn't work.</h2>
<p>The file isn't a firmware image for this bulb (or it's too big).</p>
<p>Nothing changed: the bulb is still in rescue mode, on its old firmware.
Double check that you have the right file and <a href="/">try again</a>.</p>
</section>
)html";

// Help, below the form and the failed page; %WHY% is a failed upload's
// reason, for support, or nothing.
static const char RESCUE_HELP[] PROGMEM = R"html(<aside>
<h2>Need help?</h2>
<p>The file you're looking for is named something like:</p>
<p><b>SceneMachineKaufBulb-x.x.x.bin.gz</b></p>
<p>Get it from <a href="https://scenemachine.app/firmware/kaufbulb"
target="_blank">scenemachine.app/firmware/kaufbulb</a>. You'll need to
reconnect to your regular Wi-Fi network to download it, then return to
<i>this</i> Wi-Fi network to flash the bulb. Or visit
<a href="https://scenemachine.app/support"
target="_blank">scenemachine.app/support</a> for more help.</p>
<footer>%NAME% &middot; firmware %FIRMWARE%%WHY%</footer>
</aside>
)html";

static const char RESCUE_BOTTOM[] PROGMEM = "</body></html>\n";
