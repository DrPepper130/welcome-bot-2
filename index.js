const express = require("express");
const cron = require("node-cron");

const {
  Client,
  GatewayIntentBits,
  EmbedBuilder,
  AttachmentBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  PermissionFlagsBits,
} = require("discord.js");

const {
  joinVoiceChannel,
  getVoiceConnection,
  entersState,
  VoiceConnectionStatus,
} = require("@discordjs/voice");

// ============================================
// CONFIGURATION
// ============================================

const channelIDs = [
  "1519795396107567374",
  "1519795396107567375",
  "1519795396107567376",
  "1519795396107567382",
  "1519795405225722039",
  "1519795405225722041",
  "1587164412584657118",
  "1587164417554907166",
  "1587164425922682890",
  "1587164446134894713",
  "1587164450455298118",
  "1587209170640314522",
  "1587209179620442183",
  "1587209187614527558",
  "1587209305705152602",
  "1587209313410093207",
];

function parseIDs(value) {
  return (value || "")
    .split(",")
    .map(id => id.replace(/[<@&#>]/g, "").trim())
    .filter(Boolean);
}

// ============================================
// VOICE CHANNEL CONFIGURATION
// ============================================

const VC_AUTO_KICK_ENABLED =
  (process.env.VC_AUTO_KICK_ENABLED || "true") === "true";

const VC_AUTO_KICK_CHANNEL_IDS = parseIDs(
  process.env.VC_AUTO_KICK_CHANNEL_IDS ||
  "1587627334088003745"
);

const VC_NOTIFICATION_CHANNEL_ID =
  process.env.VC_NOTIFICATION_CHANNEL_ID ||
  "1587164412584657118";

const VC_EXEMPT_ROLE_IDS = parseIDs(
  process.env.VC_EXEMPT_ROLE_IDS ||
  "1587164341088813056"
);

const VC_KICK_DELAY_SECONDS = Math.max(
  1,
  Number(process.env.VC_KICK_DELAY_SECONDS) || 10
);

const VC_KICK_MESSAGE = (
  process.env.VC_KICK_MESSAGE ||
  "{user}, purchase VIP access to continue using the cams!"
).replace(/^"(.*)"$/s, "$1");

const vcTimers = new Map();


// ============================================
// DAILY UPDATE CONFIGURATION
// ============================================

const DAILY_UPDATE_CHANNEL_IDS = parseIDs(
  process.env.DAILY_UPDATE_CHANNEL_IDS ||
  process.env.DAILY_UPDATE_CHANNEL_ID ||
  ""
);

const DAILY_UPDATE_MESSAGE =
  process.env.DAILY_UPDATE_MESSAGE || "🌙 Daily update!";

const TIMEZONE =
  process.env.TIMEZONE || "America/Phoenix";

const imgurImages = (process.env.IMGUR_IMAGES || "")
  .split(",")
  .map(url => url.trim())
  .filter(Boolean);

function pickRandomItems(array, count) {
  return [...array]
    .sort(() => Math.random() - 0.5)
    .slice(0, count);
}


// ============================================
// RENDER WEB SERVER
// ============================================

const app = express();

app.get("/", (req, res) => {
  res.status(200).send("OK - bot is running");
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`Web server listening on ${PORT}`);
});


// ============================================
// DISCORD CLIENT
// ============================================

if (!process.env.DISCORD_TOKEN) {
  console.error("Missing DISCORD_TOKEN environment variable.");
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,
  ],
});


// ============================================
// AUTOMATIC VOICE CHANNEL DISCONNECT
// ============================================

function isVCExempt(member) {
  if (!member || member.user.bot) {
    return true;
  }

  if (
    member.permissions.has(
      PermissionFlagsBits.Administrator
    )
  ) {
    return true;
  }

  return VC_EXEMPT_ROLE_IDS.some(roleId =>
    member.roles.cache.has(roleId)
  );
}

function cancelVCTimer(timerKey) {
  const existingTimer = vcTimers.get(timerKey);

  if (existingTimer) {
    clearTimeout(existingTimer);
    vcTimers.delete(timerKey);
  }
}

function startVCTimer(voiceState) {
  if (!VC_AUTO_KICK_ENABLED) return;

  const member = voiceState.member;

  if (!member || !voiceState.channelId) return;

  const timerKey =
    `${voiceState.guild.id}:${member.id}`;

  cancelVCTimer(timerKey);

  if (
    !VC_AUTO_KICK_CHANNEL_IDS.includes(
      voiceState.channelId
    )
  ) {
    return;
  }

  if (isVCExempt(member)) {
    console.log(`[VC] ${member.user.tag} is exempt.`);
    return;
  }

  const originalChannelId = voiceState.channelId;

  console.log(
    `[VC] ${member.user.tag} joined monitored VC. ` +
    `Timer started: ${VC_KICK_DELAY_SECONDS}s`
  );

  const timer = setTimeout(async () => {
    try {
      const currentMember =
        await voiceState.guild.members.fetch(member.id);

      // Stop if this timer was cancelled or replaced.
      if (vcTimers.get(timerKey) !== timer) return;

      // Make sure they are still in the same VC.
      if (
        currentMember.voice.channelId !==
        originalChannelId
      ) {
        return;
      }

      // Check whether they have gained VIP access.
      if (isVCExempt(currentMember)) return;

      // Disconnect them from voice only.
      await currentMember.voice.disconnect(
        "Voice channel access time expired"
      );

      console.log(
        `[VC] Disconnected ${currentMember.user.tag}`
      );

      // Send notification after successful disconnect.
      if (!VC_NOTIFICATION_CHANNEL_ID) return;

      const notificationChannel =
        await voiceState.guild.channels.fetch(
          VC_NOTIFICATION_CHANNEL_ID
        );

      if (
        !notificationChannel ||
        !notificationChannel.isTextBased()
      ) {
        console.error(
          "[VC] Notification channel not found."
        );
        return;
      }

      const notification = VC_KICK_MESSAGE
        .replaceAll("{user}", `<@${member.id}>`)
        .replaceAll("{username}", member.user.username);

      await notificationChannel.send({
        content: notification,
        allowedMentions: {
          parse: [],
          users: [member.id],
        },
      });

      console.log(
        `[VC] Notification sent for ${member.user.tag}`
      );

    } catch (err) {
      console.error("[VC] Auto disconnect failed:", err);

    } finally {
      if (vcTimers.get(timerKey) === timer) {
        vcTimers.delete(timerKey);
      }
    }

  }, VC_KICK_DELAY_SECONDS * 1000);

  vcTimers.set(timerKey, timer);
}

client.on("voiceStateUpdate", (oldState, newState) => {
  if (!VC_AUTO_KICK_ENABLED) return;

  // Ignore camera, mute, deafen and streaming changes.
  if (oldState.channelId === newState.channelId) {
    return;
  }

  const timerKey =
    `${newState.guild.id}:${newState.id}`;

  cancelVCTimer(timerKey);

  // Start a timer when joining or switching channels.
  if (newState.channelId) {
    startVCTimer(newState);
  }
});


// ============================================
// DAILY IMAGE UPDATE
// ============================================

async function sendDailyUpdate(
  customMessage = DAILY_UPDATE_MESSAGE
) {
  if (DAILY_UPDATE_CHANNEL_IDS.length === 0) {
    return console.error(
      "Missing DAILY_UPDATE_CHANNEL_IDS environment variable."
    );
  }

  const selectedImages = pickRandomItems(
    imgurImages,
    Math.min(6, imgurImages.length)
  );

  const downloadedImages = [];

  for (let i = 0; i < selectedImages.length; i++) {
    const imageUrl = selectedImages[i];

    try {
      const response = await fetch(imageUrl);

      if (!response.ok) {
        console.error(
          `Failed to fetch image: ${imageUrl} (${response.status})`
        );
        continue;
      }

      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      let extension =
        imageUrl.split(".").pop()?.split("?")[0] ||
        "png";

      if (
        !/^[a-zA-Z0-9]+$/.test(extension) ||
        extension.length > 5
      ) {
        extension = "png";
      }

      downloadedImages.push({
        buffer,
        name: `daily-image-${i + 1}.${extension}`,
      });

    } catch (err) {
      console.error(
        `Image download failed: ${imageUrl}`,
        err
      );
    }
  }

  let successfulSends = 0;

  for (const channelId of DAILY_UPDATE_CHANNEL_IDS) {
    try {
      const channel =
        await client.channels.fetch(channelId)
          .catch(() => null);

      if (!channel || !channel.isTextBased()) {
        console.error(
          `Could not find text channel: ${channelId}`
        );
        continue;
      }

      const files = downloadedImages.map(
        ({ buffer, name }) =>
          new AttachmentBuilder(buffer, { name })
      );

      await channel.send({
        content: customMessage,
        files,
      });

      successfulSends++;

      console.log(
        `Daily update sent to channel ${channelId}.`
      );

    } catch (err) {
      console.error(
        `Daily update failed for ${channelId}:`,
        err
      );
    }
  }

  console.log(
    `Daily update completed: ${successfulSends}/` +
    `${DAILY_UPDATE_CHANNEL_IDS.length} channels successful.`
  );
}


// ============================================
// BOT READY
// ============================================

client.once("ready", () => {
  console.log(`Bot is online as ${client.user.tag}`);

  cron.schedule(
    "0 0 * * *",
    async () => {
      try {
        await sendDailyUpdate();
      } catch (err) {
        console.error("Daily update failed:", err);
      }
    },
    {
      timezone: TIMEZONE,
    }
  );

  console.log(
    `Daily update scheduled for 12:00 AM ${TIMEZONE} ` +
    `in ${DAILY_UPDATE_CHANNEL_IDS.length} channels.`
  );

  console.log("[VC] Auto kick enabled:", VC_AUTO_KICK_ENABLED);
  console.log("[VC] Monitored channels:", VC_AUTO_KICK_CHANNEL_IDS);
  console.log("[VC] Exempt roles:", VC_EXEMPT_ROLE_IDS);
  console.log("[VC] Delay:", VC_KICK_DELAY_SECONDS);
  console.log("[VC] Notification channel:", VC_NOTIFICATION_CHANNEL_ID);

  // Monitor users already connected when the bot starts.
  if (VC_AUTO_KICK_ENABLED) {
    for (const guild of client.guilds.cache.values()) {
      for (const state of guild.voiceStates.cache.values()) {
        startVCTimer(state);
      }
    }
  }
});


// ============================================
// MESSAGE COMMANDS
// ============================================

client.on("messageCreate", async message => {

  // Debug all incoming messages
  console.log("[MESSAGE RECEIVED]", {
    channel: message.channel.id,
    guild: message.guildId,
    author: message.author.tag,
    isBot: message.author.bot,
    command: message.content.startsWith("?")
      ? message.content.split(/\s+/)[0]
      : null,
    contentLength: message.content.length,
  });

  if (message.author.bot || !message.guild) return;

  const args = message.content.trim().split(/\s+/);
  const command = args[0].toLowerCase();

  const isOwner = message.author.id === message.guild.ownerId;

  const isAdmin =
    isOwner ||
    message.member?.permissions.has(
      PermissionFlagsBits.Administrator
    );

  if (command.startsWith("?")) {
    console.log("[COMMAND DETECTED]", {
      command,
      user: message.author.tag,
      owner: isOwner,
      admin: isAdmin,
    });
  }

  // Basic connectivity test
  if (command === "?ping") {
    try {
      await message.reply("🏓 Pong! Bot is working.");
      console.log("[COMMAND] Ping successful");
    } catch (err) {
      console.error("[COMMAND] Ping failed:", err);
    }

    return;
  }

  // Check permissions for administrative commands
  const adminCommands = [
    "?joinvc",
    "?leavevc",
    "?vcstatus",
    "?dailytest",
    "?vip",
  ];

  if (adminCommands.includes(command) && !isAdmin) {
    console.log("[COMMAND] Permission denied");

    return message.reply(
      "❌ You need Administrator permissions."
    ).catch(console.error);
  }

  // ------------------------------------------
  // JOIN VOICE CHANNEL
  // ------------------------------------------

  if (command === "?joinvc") {
    if (!isAdmin) return;

    try {
      let voiceChannel = message.member.voice.channel;

      // Optional: ?joinvc CHANNEL_ID
      if (args[1]) {
        const channelId = args[1].replace(/[<#>]/g, "");

        voiceChannel =
          await message.guild.channels.fetch(channelId);
      }

      if (!voiceChannel || !voiceChannel.isVoiceBased()) {
        return message.reply(
          "Join a voice channel first, or use ?joinvc CHANNEL_ID."
        );
      }

      const botMember = message.guild.members.me;

      if (
        !voiceChannel.permissionsFor(botMember)?.has([
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.Connect,
        ])
      ) {
        return message.reply(
          "I do not have permission to join that voice channel."
        );
      }

      const connection = joinVoiceChannel({
        channelId: voiceChannel.id,
        guildId: message.guild.id,
        adapterCreator: message.guild.voiceAdapterCreator,
        selfDeaf: true,
        selfMute: true,
      });

      connection.on("error", err => {
        console.error("[VC] Connection error:", err);
      });

      try {
        await entersState(
          connection,
          VoiceConnectionStatus.Ready,
          20000
        );
      } catch (err) {
        if (
          connection.state.status !==
          VoiceConnectionStatus.Destroyed
        ) {
          connection.destroy();
        }

        throw err;
      }

      console.log(`[VC] Bot joined ${voiceChannel.name}`);

      return message.reply(
        `✅ Joined ${voiceChannel.name}.`
      );

    } catch (err) {
      console.error("[VC] Bot join failed:", err);

      return message.reply(
        "❌ Failed to join the voice channel."
      );
    }
  }

  // ------------------------------------------
  // LEAVE VOICE CHANNEL
  // ------------------------------------------

  if (command === "?leavevc") {
    if (!isAdmin) return;

    const connection = getVoiceConnection(message.guild.id);

    if (!connection) {
      return message.reply(
        "I am not connected to a voice channel."
      );
    }

    connection.destroy();

    return message.reply("✅ Left the voice channel.");
  }

  // ------------------------------------------
  // VOICE CHANNEL STATUS
  // ------------------------------------------

  if (command === "?vcstatus") {
    if (!isAdmin) return;

    const connection = getVoiceConnection(message.guild.id);

    return message.reply({
      content:
        "**Voice Channel System**\n" +
        `Auto kick: ${VC_AUTO_KICK_ENABLED ? "Enabled" : "Disabled"}\n` +
        `Delay: ${VC_KICK_DELAY_SECONDS} seconds\n` +
        `Active timers: ${vcTimers.size}\n` +
        `Bot connected: ${connection ? "Yes" : "No"}\n` +
        `Monitored channels: ${VC_AUTO_KICK_CHANNEL_IDS
          .map(id => `<#${id}>`).join(", ")}\n` +
        `Notification channel: <#${VC_NOTIFICATION_CHANNEL_ID}>`,
      allowedMentions: { parse: [] },
    });
  }

  // ------------------------------------------
  // MANUAL DAILY UPDATE
  // ------------------------------------------

  if (command === "?dailytest") {
    if (!isAdmin) return;

    try {
      const customMessage = message.content
        .replace("?dailytest", "")
        .trim();

      await sendDailyUpdate(
        customMessage || DAILY_UPDATE_MESSAGE
      );

      return message.react("✅");

    } catch (err) {
      console.error("Daily test failed:", err);
      return message.react("❌");
    }
  }

  // ------------------------------------------
  // VIP EMBED COMMAND
  // ------------------------------------------

  if (command !== "?vip") return;

  if (!isAdmin) return;

  const imgurImage = args[1];
  const accessVipContentLink = args[2];
  const clickChannelLink = args[3];

  if (
    !imgurImage ||
    !accessVipContentLink ||
    !clickChannelLink
  ) {
    return message.reply(
      "Usage: `?vip imgurImage accessVipContentLink clickChannelLink`"
    );
  }

  try {
    const embed = new EmbedBuilder()
      .setColor(0x00ff66)
      .setTitle("🔞 Redeem your VIP Access key here! 🔞")
      .setDescription(
        "**Follow the simple steps below to unlock your private vault!**\n\n" +
        `> Click [# 👑・VIP-ACCESS](${clickChannelLink}).\n` +
        "> Complete checkout to redeem your key.\n" +
        "> Press Redeem Key and enter the key.\n" +
        "> Done - enjoy your access!"
      )
      .setImage(imgurImage);

    const buttons = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setLabel("Access VIP Content")
        .setStyle(ButtonStyle.Link)
        .setURL(accessVipContentLink),

      new ButtonBuilder()
        .setCustomId("redeem_key")
        .setLabel("Redeem Key")
        .setStyle(ButtonStyle.Success)
    );

    await message.channel.send({
      embeds: [embed],
      components: [buttons],
    });

  } catch (err) {
    console.error("VIP embed failed:", err);
    await message.reply("❌ Failed to create VIP embed.");
  }
});


// ============================================
// VIP REDEMPTION INTERACTIONS
// ============================================

client.on("interactionCreate", async interaction => {
  console.log("INTERACTION RECEIVED:", {
    guild: interaction.guildId,
    button: interaction.customId,
    process: process.pid,
  });

  if (interaction.isButton()) {
    if (interaction.customId !== "redeem_key") return;

    const modal = new ModalBuilder()
      .setCustomId("redeem_key_modal")
      .setTitle("Redeem VIP Key");

    const keyInput = new TextInputBuilder()
      .setCustomId("vip_key")
      .setLabel("Enter your VIP key")
      .setPlaceholder("Paste your key here")
      .setStyle(TextInputStyle.Short)
      .setRequired(true);

    const row = new ActionRowBuilder()
      .addComponents(keyInput);

    modal.addComponents(row);

    try {
      await interaction.showModal(modal);

      console.log(
        "Redemption modal opened successfully"
      );

    } catch (err) {
      console.error("Redemption modal failed:", err);
    }

    return;
  }

  if (interaction.isModalSubmit()) {
    if (
      interaction.customId !== "redeem_key_modal"
    ) {
      return;
    }

    const vipKey =
      interaction.fields.getTextInputValue("vip_key");

    console.log(
      `VIP key submitted by ${interaction.user.tag} ` +
      `(${interaction.user.id}): ${vipKey}`
    );

    await interaction.reply({
      content:
        "✅ Your key was submitted. Please wait while it is reviewed.",
      ephemeral: true,
    });
  }
});


// ============================================
// WELCOME MESSAGES
// ============================================

client.on("guildMemberAdd", async member => {
  console.log(
    `New member joined: ${member.user.tag} (${member.id})`
  );

  const intervalMs = 200;

  channelIDs.forEach((channelId, i) => {
    setTimeout(async () => {
      const channel =
        member.guild.channels.cache.get(channelId);

      if (!channel) return;

      try {
        const msg = await channel.send(
          `Hey <@${member.id}>, enjoy your stay! 😘💦`
        );

        setTimeout(() => {
          msg.delete().catch(() => {});
        }, 6000);

      } catch (err) {
        console.error(
          `Failed in channel ${channelId}:`,
          err
        );
      }

    }, i * intervalMs);
  });
});


// ============================================
// START BOT
// ============================================

async function startBot() {
  const response = await fetch(
    "https://discord.com/api/v10/applications/@me",
    {
      headers: {
        Authorization: `Bot ${process.env.DISCORD_TOKEN}`,
      },
    }
  );

  if (!response.ok) {
    throw new Error(
      `Discord API error: ${response.status}`
    );
  }

  const app = await response.json();

  console.log(
    "HTTP interaction endpoint:",
    app.interactions_endpoint_url
      ? new URL(app.interactions_endpoint_url).hostname
      : "None"
  );

  const flags = app.flags || 0;

  console.log("Application:", app.name);
  console.log("Application ID:", app.id);

  console.log(
    "Server Members Intent:",
    Boolean(flags & ((1 << 14) | (1 << 15)))
  );

  console.log(
    "Message Content Intent:",
    Boolean(flags & ((1 << 18) | (1 << 19)))
  );

  await client.login(process.env.DISCORD_TOKEN);
}

startBot().catch(err => {
  console.error("Startup failed:", err.message);
  process.exit(1);
});
