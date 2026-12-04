# SlotSwitch

SlotSwitch is an appointment receptionist you can talk to, type to, or use as a calendar. All three ways of interacting use the same scheduling rules and SQLite database. This guide describes what is implemented and how to try it.

## What you can do

| Feature | How it works |
| --- | --- |
| Browse the calendar | Pick a service and date, or use the arrows to go to a different week. The calendar calculates available start times from business hours, service duration, staff availability, and existing bookings. |
| Find an opening | Ask for a day, a time, or a time window, such as “Find a haircut Friday after 5 PM.” The receptionist reads up to four matching times aloud and displays the full set in the calendar. You can choose a spoken option by number or say the exact time. |
| Find the next opening | Ask “What’s the next available appointment?” SlotSwitch searches up to 31 days ahead for the selected service and offers the first opening. Confirm before it is booked. |
| Book an appointment | Click **New appointment** if you are managing another booking, then pick an available slot. You can also say “Book a haircut Friday at 5 PM.” Review the proposed details, then click **Confirm booking** or say “Confirm the booking.” |
| View your appointments | Click **My appointments** or say “Show my appointments.” The app looks up upcoming bookings associated with this browser. If there are several, choose the one you want to manage. |
| Reschedule | Say “Move my appointment to Saturday at 11 AM,” or open **My appointments**, choose the appointment, and select a new slot. Confirm the move to save it. If someone takes the proposed slot first, the original appointment stays booked. |
| Cancel | Say “Cancel my appointment” to cancel a single matching booking immediately. If several match, SlotSwitch asks which one and makes the cancellation when you choose. In the calendar, select the appointment, then use **Request cancellation** and **Confirm cancellation**. |
| Ask business questions | Ask about opening hours, the price of the selected service, or an FAQ supplied by the business owner. The app reports when a price or answer is unavailable. |

Booking and rescheduling changes take effect after confirmation. Say “Never mind” to leave an open proposal unchanged. Before saving, the backend checks that the slot is still free and the original appointment is current. It reports success only after SQLite commits the change. Repeating a confirmation for an already handled proposal cannot create a second booking.

## Confirm several appointments together

Choose **New appointment**, select a service and date, enter an optional appointment name and pick an available time. Choose **Review appointment**, then **Add another appointment**. Repeat for more dates and choose **Confirm all** once. Selections are temporary until confirmed. If any selected time is taken before confirmation, the entire group is rejected.

You can also say “Book a meeting tomorrow at 10 AM and a haircut Friday at 4 PM”, then “Confirm both”. To build the group one turn at a time, say “Add another appointment” after each proposed time and “Confirm all” after the last.

## Weekly appointments and calendar files

Say “Book a meeting Friday at 3 PM weekly for three weeks” and “Confirm all”. You can choose two to eight weeks. Each appointment is saved separately at the same business-local time. An unavailable week prevents the whole group from being saved. Use **Save to calendar** on a receipt to download all the appointments in that receipt as an ICS file. Import it into a calendar app. Later changes in SlotSwitch require a fresh export.

Use the time-of-day filters to narrow down a long list of openings. Turn off **Allow voice interruptions** for uninterrupted replies on speakerphone. The browser remembers your choice and the Interrupt button remains available.

## Try it with the starter schedule

The starter profile uses **Asia/Kolkata** and offers a 30-minute Haircut and a 15-minute Consultation. It opens daily from 8 AM to 9 PM. Meeting, Interview, Workout, Class, Reminder and Personal are also available. Try “Schedule a project review tomorrow at 3 PM” for a custom 30-minute appointment. Reminders are calendar entries only. These examples depend on the slot still being available. You can speak them in a call or enter them using **Type instead**.

1. “Find a haircut Friday after 5 PM.”
2. “The first one.”
3. “Confirm the booking.”
4. “Show my appointments.”
5. “Move my appointment to Saturday at 11 AM.”
6. “Confirm the move.”
7. “Cancel my appointment.”

You can also start with an exact request such as “Add a schedule for a haircut on Friday at 5 PM.” If the date matches multiple services or the time lacks AM or PM, specify the service or time more clearly.

## Voice calls and transcripts

Choose a provider next to **Start voice call**, then start the call and allow microphone access if prompted. After **Connecting**, wait for **Listening**. For everyday conversation, say one request and pause. SlotSwitch transcribes it, responds aloud, and automatically listens again. The console shows the current status, live partial transcription in cloud mode, and the latest exchange. The calendar updates as the conversation changes appointments.

- **Speaking** means the reply is playing. Speak over it or say “wait” to stop. When the app detects possible caller speech, it briefly pauses playback to check that speech continues after the speaker echo fades. If it hears silence, playback resumes automatically. Audio from before the interruption only helps detect that someone spoke. When the console says “Reply stopped”, continue or repeat the request so playback and caller speech stay separate.
- **Send question** finalizes a stalled cloud transcript. **Type instead** gives you an editable draft from the current transcript when one is available.
- **Mute** pauses microphone capture. **End call** releases the microphone. In Gemini and DeepSeek calls, you can say “Repeat that” to hear the answer again or “Hang up” to end the call.
- A startup error leaves you in control. Retry voice after addressing the reported microphone, configuration, or service error. You can also switch providers or choose typing.
- Changing providers stops the current audio session. Your calendar, transcript, and pending confirmation stay in the page. Start a new call to speak with the new provider.

## Providers and API usage

| Selector | Text interpretation | Voice input and output |
| --- | --- | --- |
| **Gemini** | Gemini Flash by default. Requires server-side `GEMINI_API_KEY` for model requests. | Deepgram streams the transcript using `DEEPGRAM_API_KEY`. The browser reads the answer aloud. |
| **DeepSeek V4.1 Flash** | FreeModel serves DeepSeek by default. Requires server-side `FREEMODEL_API_KEY` for model requests. | Uses the same Deepgram transcription and browser playback as Gemini. |
| **Local** | Ollama with `qwen3:1.7b` by default. | whisper.cpp transcribes speech and Piper produces spoken replies. Local typing needs Ollama alone. |

Gemini is selected on the first visit. The browser remembers your choice. Common requests such as “next available appointment,” exact booking commands, confirmations, cancellations, and configured hours are handled by the backend without text-model calls. If a request needs model interpretation, the backend can make one model request and validates the result before using it. Cloud voice still uses Deepgram for transcription. Browser playback and replay use no text-model request. Local voice records when it detects speech and sends the recording after roughly 800 ms of silence or at the 12-second limit.

## Run the app

Run the app with Node.js 24 or newer from this directory.

```powershell
npm ci
if (!(Test-Path .env)) { Copy-Item .env.example .env }
node --env-file-if-exists=.env server.mjs
```

Open [SlotSwitch](http://127.0.0.1:4186). Use the copy command for initial setup. Enter the real key on the `GEMINI_API_KEY=` line in the local `.env` file and restart the server. The server alone reads the key. `GEMINI_MODEL` defaults to `gemini-flash-latest`. Generation requires access on the associated Google AI project. [Google model documentation](https://ai.google.dev/gemini-api/docs/models)

Set `DEEPGRAM_API_KEY` in the server's `.env` to enable streaming transcription. Gemini voice sends 16 kHz mono PCM over an encrypted WebRTC data channel to the backend, which streams it to Deepgram Nova-3. Google receives text through `streamGenerateContent`. Browser speech synthesis reads server-validated phrases and stops when the caller interrupts. Local mode uses automatic speech detection with whisper.cpp and Piper. [Deepgram streaming speech](https://developers.deepgram.com/reference/speech-to-text/listen-streaming) · [Gemini text streaming](https://ai.google.dev/api/generate-content)

Voice needs localhost or HTTPS for microphone access. The default WebRTC setup uses direct ICE candidates for running on one laptop. Remote browsers need network access to the backend's WebRTC UDP candidates and may need TURN. Echo cancellation is enabled. A physical speaker test remains necessary to check acoustic interruption in the room.

## Configure the business

SlotSwitch uses `starter-business.json` on first launch. The calendar identifies the Asia/Kolkata starter schedule as for testing. Replace it with your business details in `business.json` or set `SLOTSWITCH_CONFIG` to an absolute owner configuration path, then restart. Owner configuration takes precedence and invalid settings are reported on the calendar. Appointments start empty.

| Field | Value |
| --- | --- |
| `name` | Display name |
| `timeZone` | IANA name such as `America/New_York` |
| `services` | Array of objects with unique `id`, `name`, integer `durationMinutes`, and optional `price` text including currency |
| `hours` | Object keyed by `mon`, `tue`, `wed`, `thu`, `fri`, `sat`, `sun`. A day's value is a list of local opening intervals such as `[["09:00","12:00"],["13:00","17:00"]]`. Omit closed days. Split overnight intervals at midnight, using `24:00` as the closing time. |
| `staff` | Optional array of objects with unique `id` and `name`, optional `hours` for individual availability, and optional `services` listing service IDs. An empty list uses one shared appointment resource. |
| `faqs` | Optional object mapping caller questions to owner-approved answers |
| `slotMinutes` | Optional interval between starts, 15 minutes by default |

## Store and build

Appointments persist in SQLite at `data/slotswitch.sqlite`. Set `SLOTSWITCH_DB_PATH` to use a different writable file. A new database starts empty. A one-year HttpOnly cookie links this browser profile to its bookings across restarts. Use **My appointments** on the same browser and host. Anyone sharing the browser profile can manage these appointments. Clearing cookies loses access. Older code-based bookings remain reserved and cannot be linked automatically. Pending proposals are temporary. The database stores appointments, while the transcript is held in the page for the current visit.

```powershell
node --test
node build.mjs
node --env-file-if-exists=.env dist/server.mjs
```

The build copies the current business config and runtime to `dist/`. Rebuild after changes or set `SLOTSWITCH_CONFIG` to an absolute owner config path. `PORT` defaults to `4186` and `HOST` defaults to `127.0.0.1`. Behind HTTPS termination, set `SLOTSWITCH_SECURE_COOKIE=1` for secure session cookies.


## Set up DeepSeek or Local mode

For **DeepSeek V4.1 Flash**, set `FREEMODEL_API_KEY` in the server's `.env` and restart. `FREEMODEL_MODEL` defaults to `deepseek-v4.1-flash`. Cloud voice uses Deepgram keep-alive messages during long silent gaps to avoid sending continuous audio. [FreeModel setup](https://freemodel.in/docs) · [Deepgram keep-alive](https://developers.deepgram.com/docs/audio-keep-alive)

### Start SlotSwitch and Ollama

If Ollama is already running, leave it running. Otherwise open Ollama or run this in its own PowerShell window.

```powershell
ollama serve
```

Check the installed model from a separate window.

```powershell
ollama list
```

Use the existing `qwen3:1.7b`. If it is missing, install it once with `ollama pull qwen3:1.7b`. From the SlotSwitch repository, start the backend.

```powershell
node --env-file-if-exists=.env server.mjs
```

Open [SlotSwitch](http://127.0.0.1:4186), select **Local**, and choose **Type instead** to use the installed Ollama model. Local text works with `GEMINI_API_KEY` unset. Business details still come from `business.json`.

The defaults are `OLLAMA_BASE_URL=http://127.0.0.1:11434` and `OLLAMA_MODEL=qwen3:1.7b`. The default address expects Ollama and the SlotSwitch backend on the same laptop. A publicly hosted backend needs its own reachable Ollama service. Set `OLLAMA_BASE_URL` to that private service URL. Local voice also needs backend access to the Whisper and Piper services. [Ollama API](https://docs.ollama.com/api/chat)

### One-time Local voice setup on Windows

1. Download the Windows x64 CPU bundle from the [whisper.cpp releases](https://github.com/ggml-org/whisper.cpp/releases/latest). Extract it and open PowerShell in the directory containing `whisper-server.exe`. Download the English model once, then leave the server running.

   ```powershell
   Invoke-WebRequest https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin -OutFile ggml-tiny.en.bin
   .\whisper-server.exe -m .\ggml-tiny.en.bin -l en -ng --host 127.0.0.1 --port 8080
   ```

   On later starts run only the second command. The app posts short 16 kHz PCM WAV turns to `/inference`. [whisper.cpp server](https://github.com/ggml-org/whisper.cpp/tree/master/examples/server)

2. In another PowerShell window with Python installed, choose a directory for the Piper voice files. Install Piper and download one voice there. Leave its server running.

   ```powershell
   python -m pip install "piper-tts[http]"
   python -m piper.download_voices en_US-lessac-medium
   python -m piper.http_server -m en_US-lessac-medium --host 127.0.0.1 --port 5000
   ```

   On later starts run only the last command from the same voice directory. [Piper HTTP setup](https://github.com/OHF-Voice/piper1-gpl/blob/main/docs/API_HTTP.md)

The defaults are `WHISPER_BASE_URL=http://127.0.0.1:8080` and `PIPER_BASE_URL=http://127.0.0.1:5000`. Set those in `.env` and restart SlotSwitch only if you use different service addresses. With the services up, start a Local call and say “Find me an appointment Friday after five.” Wait for the spoken reply, say the slot you want, then say “Confirm the booking.”

## Current scope and verification

- The current app covers appointment booking, rescheduling, cancellation, availability, and configured business FAQs. There is no waitlist, external calendar sync, or email or SMS confirmation.
- Automated tests cover slot rules, overlapping booking attempts, duplicate confirmations, browser ownership, provider switching, and spoken scheduling commands. Browser regression checks covered booking, restart, rescheduling, and cancellation, plus the voice commands with simulated speech.
- A live Deepgram test using prerecorded speech returned matching text and finished browser playback. Physical microphone and speaker behavior and a live Local call through whisper.cpp and Piper still need a device check.

