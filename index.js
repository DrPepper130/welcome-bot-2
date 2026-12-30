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

const VC_NOTIFICATION_DURATION_MS = 7000;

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
  console.error("Missing DISCORD_TOKEN.");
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
// VC PERMISSION SYSTEM
// ============================================

function isVCExempt(member) {
  if (!member || member.user.bot) return true;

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
  const timer = vcTimers.get(timerKey);

  if (timer) {
    clearTimeout(timer);
    vcTimers.delete(timerKey);
  }
}

// Get all monitored voice channels in a server.
function getMonitoredChannels(guild) {
  return VC_AUTO_KICK_CHANNEL_IDS
    .map(id => guild.channels.cache.get(id))
    .filter(channel =>
      channel && channel.isVoiceBased()
    );
}

// Check whether the member has a personal Connect denial.
function isVCBlocked(channel, memberId) {
  const overwrite =
    channel.permissionOverwrites.cache.get(memberId);

  return Boolean(
    overwrite?.deny.has(PermissionFlagsBits.Connect)
  );
}

// Lock the member out of the monitored voice channels.
async function lockMemberVC(member) {
  const channels = getMonitoredChannels(member.guild);

  let successfulLocks = 0;

  for (const channel of channels) {
    try {
      await channel.permissionOverwrites.edit(
        member,
        {
          Connect: false,
        },
        {
          reason: "Free voice channel trial expired",
        }
      );

      successfulLocks++;

      console.log(
        `[VC] Locked ${member.user.tag} out of ${channel.name}`
      );

    } catch (err) {
      console.error(
        `[VC] Failed to lock ${member.user.tag} out of ${channel.name}:`,
        err
      );
    }
  }

  return successfulLocks;
}

// Restore access without changing unrelated permissions.
async function unlockMemberVC(guild, memberId) {
  const channels = getMonitoredChannels(guild);

  for (const channel of channels) {
    try {
      const overwrite =
        channel.permissionOverwrites.cache.get(memberId);

      if (!overwrite) continue;

      if (
        !overwrite.deny.has(
          PermissionFlagsBits.Connect
        )
      ) {
        continue;
      }

      const remainingDenials =
        overwrite.deny.remove(
          PermissionFlagsBits.Connect
        );

      // Delete empty overrides to avoid accumulating them.
      if (
        remainingDenials.bitfield === 0n &&
        overwrite.allow.bitfield === 0n
      ) {
        await overwrite.delete(
          "Voice channel access restored"
        );
      } else {
        await channel.permissionOverwrites.edit(
          memberId,
          {
            Connect: null,
          },
          {
            type: 1,
            reason: "Voice channel access restored",
          }
        );
      }

      console.log(
        `[VC] Restored access for ${memberId} in ${channel.name}`
      );

    } catch (err) {
      console.error(
        `[VC] Failed to restore access for ${memberId}:`,
        err
      );
    }
  }
}

// ============================================
// TEMPORARY VC NOTIFICATION
// ============================================

async function sendVCNotification(member) {
  if (!VC_NOTIFICATION_CHANNEL_ID) return;

  try {
    const channel = await member.guild.channels.fetch(
      VC_NOTIFICATION_CHANNEL_ID
    );

    if (!channel || !channel.isTextBased()) {
      console.error("[VC] Notification channel not found.");
      return;
    }

    const notification = VC_KICK_MESSAGE
      .replaceAll("{user}", `<@${member.id}>`)
      .replaceAll("{username}", member.user.username);

    const sentMessage = await channel.send({
      content: notification,
      allowedMentions: {
        parse: [],
        users: [member.id],
      },
    });

    console.log(
      `[VC] Notification sent for ${member.user.tag}`
    );

    // Delete notification after seven seconds.
    setTimeout(() => {
      sentMessage.delete().catch(err => {
        console.error(
          "[VC] Notification deletion failed:",
          err
        );
      });
    }, VC_NOTIFICATION_DURATION_MS);

  } catch (err) {
    console.error("[VC] Notification failed:", err);
  }
}

// ============================================
// AUTOMATIC VC TRIAL
// ============================================

async function startVCTimer(voiceState) {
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

  // VIP members, bots and administrators are exempt.
  if (isVCExempt(member)) return;

  const originalChannelId = voiceState.channelId;
  const voiceChannel = voiceState.channel;

  // Backup enforcement for members already blocked.
  if (isVCBlocked(voiceChannel, member.id)) {
    try {
      await member.voice.disconnect(
        "Voice channel trial already expired"
      );
    } catch (err) {
      console.error("[VC] Blocked member disconnect failed:", err);
    }

    return;
  }

  console.log(
    `[VC] ${member.user.tag} started a ` +
    `${VC_KICK_DELAY_SECONDS}-second trial`
  );

  const timer = setTimeout(async () => {
    try {
      const currentMember =
        await voiceState.guild.members.fetch({
          user: member.id,
          force: true,
        });

      if (vcTimers.get(timerKey) !== timer) return;

      if (
        currentMember.voice.channelId !==
        originalChannelId
      ) {
        return;
      }

      // Check whether they purchased VIP during the trial.
      if (isVCExempt(currentMember)) return;

      // Permanently deny Connect until access is restored.
      const successfulLocks =
        await lockMemberVC(currentMember);

      if (successfulLocks === 0) {
        console.error(
          "[VC] No channel restrictions were applied."
        );
        return;
      }

      // Check VIP status again after applying restrictions.
      if (isVCExempt(currentMember)) {
        await unlockMemberVC(
          currentMember.guild,
          currentMember.id
        );
        return;
      }

      // Disconnect only if still in a monitored channel.
      if (
        VC_AUTO_KICK_CHANNEL_IDS.includes(
          currentMember.voice.channelId
        )
      ) {
        await currentMember.voice.disconnect(
          "Free voice channel trial expired"
        );
      }

      console.log(
        `[VC] Trial expired for ${currentMember.user.tag}`
      );

      await sendVCNotification(currentMember);

    } catch (err) {
      console.error("[VC] Trial expiration failed:", err);

    } finally {
      if (vcTimers.get(timerKey) === timer) {
        vcTimers.delete(timerKey);
      }
    }

  }, VC_KICK_DELAY_SECONDS * 1000);

  vcTimers.set(timerKey, timer);
}

// ============================================
// VOICE STATE EVENTS
// ============================================

client.on("voiceStateUpdate", (oldState, newState) => {
  if (!VC_AUTO_KICK_ENABLED) return;

  // Ignore mute, deafen, camera and stream changes.
  if (oldState.channelId === newState.channelId) {
    return;
  }

  const timerKey =
    `${newState.guild.id}:${newState.id}`;

  cancelVCTimer(timerKey);

  if (newState.channelId) {
    startVCTimer(newState).catch(err => {
      console.error("[VC] Voice state error:", err);
    });
  }
});

// ============================================
// MEMBERSHIP AND VIP ROLE EVENTS
// ============================================

// Clear restrictions when someone leaves the server.
client.on("guildMemberRemove", async member => {
  const timerKey = `${member.guild.id}:${member.id}`;

  cancelVCTimer(timerKey);

  await unlockMemberVC(member.guild, member.id);

  console.log(
    `[VC] Trial reset for departed member ${member.id}`
  );
});

// Restore access when someone receives the VIP role.
client.on("guildMemberUpdate", async (oldMember, newMember) => {
  const timerKey =
    `${newMember.guild.id}:${newMember.id}`;

  const wasExempt = isVCExempt(oldMember);
  const nowExempt = isVCExempt(newMember);

  if (!wasExempt && nowExempt) {
    cancelVCTimer(timerKey);

    await unlockMemberVC(
      newMember.guild,
      newMember.id
    );

    console.log(
      `[VC] VIP access restored for ${newMember.user.tag}`
    );
  }

  // If VIP is removed, restart the trial if connected.
  if (
    wasExempt &&
    !nowExempt &&
    newMember.voice.channelId
  ) {
    startVCTimer(newMember.voice).catch(console.error);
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
      "Missing DAILY_UPDATE_CHANNEL_IDS."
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

client.once("clientReady", () => {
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
  console.log("[VC] Notification duration: 7 seconds");

  console.log(
    "[BOT] Connected servers:",
    client.guilds.cache.map(guild => ({
      name: guild.name,
      id: guild.id,
    }))
  );

  if (VC_AUTO_KICK_ENABLED) {
    for (const guild of client.guilds.cache.values()) {
      for (const state of guild.voiceStates.cache.values()) {
        startVCTimer(state).catch(console.error);
      }
    }
  }
});

// ============================================
// MESSAGE COMMANDS
// ============================================

client.on("messageCreate", async message => {
  if (message.author.bot || !message.guild) return;

  const args = message.content.trim().split(/\s+/);
  const command = args[0].toLowerCase();

  const isOwner =
    message.author.id === message.guild.ownerId;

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

  // Basic connectivity test.
  if (command === "?ping") {
    return message.reply(
      "🏓 Pong! Bot is working."
    ).catch(console.error);
  }

  const adminCommands = [
    "?joinvc",
    "?leavevc",
    "?vcstatus",
    "?vcreset",
    "?dailytest",
    "?vip",
  ];

  if (adminCommands.includes(command) && !isAdmin) {
    return message.reply(
      "❌ You need Administrator permissions."
    ).catch(console.error);
  }

  // ------------------------------------------
  // JOIN VOICE CHANNEL
  // ------------------------------------------

  if (command === "?joinvc") {
    try {
      let voiceChannel = message.member.voice.channel;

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
    const connection =
      getVoiceConnection(message.guild.id);

    if (!connection) {
      return message.reply(
        "I am not connected to a voice channel."
      );
    }

    connection.destroy();

    return message.reply("✅ Left the voice channel.");
  }

  // ------------------------------------------
  // RESET A MEMBER'S VC TRIAL
  // ------------------------------------------

  if (command === "?vcreset") {
    const memberId = args[1]
      ?.replace(/[<@!>]/g, "");

    if (!memberId || !/^\d+$/.test(memberId)) {
      return message.reply(
        "Usage: ?vcreset @user"
      );
    }

    try {
      const member =
        await message.guild.members.fetch(memberId);

      cancelVCTimer(
        `${message.guild.id}:${member.id}`
      );

      await unlockMemberVC(
        message.guild,
        member.id
      );

      if (member.voice.channelId) {
        await startVCTimer(member.voice);
      }

      return message.reply({
        content: `✅ VC trial reset for <@${member.id}>.`,
        allowedMentions: { parse: [] },
      });

    } catch (err) {
      console.error("[VC] Manual reset failed:", err);

      return message.reply(
        "❌ Could not reset that member's trial."
      );
    }
  }

  // ------------------------------------------
  // VOICE CHANNEL STATUS
  // ------------------------------------------

  if (command === "?vcstatus") {
    const connection =
      getVoiceConnection(message.guild.id);

    const blockedMembers = new Set();

    for (const channel of getMonitoredChannels(message.guild)) {
      for (
        const overwrite of
        channel.permissionOverwrites.cache.values()
      ) {
        if (
          overwrite.type === 1 &&
          overwrite.deny.has(
            PermissionFlagsBits.Connect
          )
        ) {
          blockedMembers.add(overwrite.id);
        }
      }
    }

    const activeTimers = [...vcTimers.keys()]
      .filter(key =>
        key.startsWith(`${message.guild.id}:`)
      ).length;

    return message.reply({
      content:
        "**Voice Channel System**\n" +
        `Auto kick: ${VC_AUTO_KICK_ENABLED ? "Enabled" : "Disabled"}\n` +
        `Trial duration: ${VC_KICK_DELAY_SECONDS} seconds\n` +
        `Notification duration: 7 seconds\n` +
        `Active timers: ${activeTimers}\n` +
        `Blocked members: ${blockedMembers.size}\n` +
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
    try {
      const customMessage = args.slice(1).join(" ");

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

    await message.reply(
      "❌ Failed to create VIP embed."
    );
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
// WELCOME MESSAGES AND TRIAL RESET
// ============================================

client.on("guildMemberAdd", async member => {
  console.log(
    `New member joined: ${member.user.tag} (${member.id})`
  );

  // Restore their free trial when they rejoin the server.
  cancelVCTimer(
    `${member.guild.id}:${member.id}`
  );

  await unlockMemberVC(
    member.guild,
    member.id
  );

  console.log(
    `[VC] New trial available for ${member.user.tag}`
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

  const application = await response.json();

  console.log(
    "HTTP interaction endpoint:",
    application.interactions_endpoint_url
      ? new URL(application.interactions_endpoint_url).hostname
      : "None"
  );

  const flags = application.flags || 0;

  console.log("Application:", application.name);
  console.log("Application ID:", application.id);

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
