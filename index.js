require('dotenv').config();
const http = require('http');
const {
  Client, GatewayIntentBits, Events, SlashCommandBuilder, EmbedBuilder, MessageFlags, ChannelType,
  PermissionFlagsBits: P, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle,
  StringSelectMenuBuilder, UserSelectMenuBuilder,
} = require('discord.js');
const { joinVoiceChannel, getVoiceConnection, VoiceConnectionStatus, entersState } = require('@discordjs/voice');

const {
  TOKEN, GUILD_ID = '', YETKILI_ROL_ID = '', YONETICI_ROL_ID = '', TICKET_KATEGORI_ID = '', LOG_KANAL_ID = '',
  BRAND_NAME = 'Beyazatlı Family', PORT = 3000, PANEL_GIF_URL = '',
} = process.env;
const missing = Object.entries({ TOKEN, YETKILI_ROL_ID, TICKET_KATEGORI_ID }).filter(([, v]) => !v).map(([k]) => k);
if (missing.length) {
  console.error(`HATA: Render → Environment kısmında eksik değişken: ${missing.join(', ')}`);
  process.exit(1);
}
const STAFF = YETKILI_ROL_ID.split(',').map((s) => s.trim()).filter(Boolean);

http.createServer((_, res) => res.end('Ticket botu aktif')).listen(PORT);
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  presence: { status: 'online', activities: [{ name: 'Beyazatlı Family', state: 'Beyazatlı Family', type: 4 }] }, // 4 = özel durum
});
const opening = new Set();
// Bilet türleri: istediğin gibi değiştirebilirsin
const TYPES = {
  oyun: { label: 'Oyun İçi Sorunlar & Rol Hataları', emoji: '🎮' },
  genel: { label: 'Genel Destek', emoji: '💬' },
  sikayet: { label: 'Şikayet', emoji: '⚠️' },
  basvuru: { label: 'Yetkili Başvurusu', emoji: '🛡️' },
  oneri: { label: 'Öneri', emoji: '💡' },
  teknik: { label: 'Teknik Destek', emoji: '🛠️' },
  ceza: { label: 'Ceza / Ban İtirazı', emoji: '⚖️' },
  partner: { label: 'Partnerlik Başvurusu', emoji: '🤝' },
  cekilis: { label: 'Çekiliş & Ödül', emoji: '🎁' },
};

const ticketButtons = (claimed = false) => row(
  ...(claimed ? [] : [button('ticket:claim', 'Üstlen', '🙋', ButtonStyle.Success)]),
  button('ticket:add', 'Kişi Ekle', '➕', ButtonStyle.Primary),
  button('ticket:remove', 'Kişi Çıkar', '➖', ButtonStyle.Secondary),
  button('ticket:close', 'Bileti Kapat', '🔒', ButtonStyle.Danger),
);

// Sadece yetkililer bilete kişi ekleyip çıkarabilir
async function changeMember(i) {
  const owner = ownerOf(i.channel);
  if (!owner) return i.reply(hidden('Bu bir bilet kanalı değil.'));
  if (!isStaff(i)) return i.reply(hidden('Bunu yalnızca yetkililer yapabilir.'));
  const command = i.isChatInputCommand();
  const add = command ? i.options.getSubcommand() === 'ekle' : i.customId === 'ticket:adduser';
  const id = command ? i.options.getUser('kisi').id : i.values[0];
  const done = (text) => i.editReply({ embeds: [card('🎫 Destek', text)], components: [] });
  if (command) await i.deferReply({ flags: MessageFlags.Ephemeral });
  else await i.deferUpdate();
  if (id === owner || id === client.user.id) return done('Bu üye üzerinde işlem yapılamaz.');
  if (add) {
    await i.channel.permissionOverwrites.edit(id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true });
  } else {
    if (!i.channel.permissionOverwrites.cache.has(id)) return done('Bu kişi bilete sonradan eklenmemiş.');
    await i.channel.permissionOverwrites.delete(id);
  }
  await done('İşlem tamam.');
  const text = `<@${id}> ${i.user} tarafından bilete ${add ? 'eklendi' : 'eklenenlerden çıkarıldı'}.`;
  await i.channel.send({ embeds: [card(add ? '➕ Kişi eklendi' : '➖ Kişi çıkarıldı', text)] });
  await log(i.guild, add ? '➕ Bilete kişi eklendi' : '➖ Biletten kişi çıkarıldı', `${i.channel}\n${text}`);
}

function panelMessage(guild) {
  const icon = guild.iconURL({ size: 256 }) ?? undefined;
  const embed = new EmbedBuilder()
    .setColor(0xf97316)
    .setAuthor({ name: `${BRAND_NAME.toLocaleUpperCase('tr')} • DESTEK SİSTEMİ`, iconURL: icon })
    .setTitle(BRAND_NAME.toLocaleUpperCase('tr'))
    .setDescription('✨ **Destek Sistemi Hakkında:**\nAşağıdaki seçeneklerden uygun olanı seçerek hemen bir ticket oluşturabilirsiniz.\n\n'
      + '🔗 **Sunucu Bilgisi:**\nSunucumuzun kurallarını okumayı unutmayın!')
    .setThumbnail(icon ?? null)
    .setFooter({ text: `${BRAND_NAME} | Ticket Sistemi`, iconURL: client.user.displayAvatarURL() })
    .setTimestamp();
  if (/^https:\/\/\S+$/.test(PANEL_GIF_URL)) embed.setImage(PANEL_GIF_URL);
  return {
    embeds: [embed],
    components: [row(
      button('ticket:other', 'Diğer Kategoriler', '📁', ButtonStyle.Secondary),
      button('ticket:open', TYPES.oyun.label, TYPES.oyun.emoji, ButtonStyle.Secondary),
    )],
  };
}

function ticketForm(key) {
  const input = new TextInputBuilder().setCustomId('konu').setLabel('Sorununu kısaca anlat')
    .setStyle(TextInputStyle.Paragraph).setMinLength(5).setMaxLength(500).setRequired(true);
  return new ModalBuilder().setCustomId(`ticket:form:${key}`).setTitle(TYPES[key].label.slice(0, 45)).addComponents(row(input));
}

const card = (title, text, color = 0x5865f2) => new EmbedBuilder()
  .setColor(color).setTitle(title).setDescription(text).setFooter({ text: `${BRAND_NAME} • Destek` }).setTimestamp();
const button = (id, label, emoji, style) => new ButtonBuilder().setCustomId(id).setLabel(label).setEmoji(emoji).setStyle(style);
const row = (...items) => new ActionRowBuilder().addComponents(...items);
const isStaff = (i) => i.memberPermissions.has(P.ManageGuild) || STAFF.some((id) => i.member.roles.cache.has(id));
// Paneli yalnızca yönetici rolündekiler gönderebilir
const isManager = (i) => YONETICI_ROL_ID.split(',').some((id) => i.member.roles.cache.has(id.trim()));
const ownerOf = (channel) => /^ticket:(\d+)/.exec(channel.topic ?? '')?.[1];
const hidden = (text) => ({ embeds: [card('🎫 Destek', text)], flags: MessageFlags.Ephemeral });

async function log(guild, title, text) {
  const channel = guild.channels.cache.get(LOG_KANAL_ID);
  if (channel?.isTextBased()) await channel.send({ embeds: [card(title, text)] }).catch((e) => console.error('Log:', e.message));
}

const findTicket = (guild, userId) => guild.channels.cache.find((c) => c.parentId === TICKET_KATEGORI_ID && ownerOf(c) === userId);

async function openTicket(i) {
  const { guild, user } = i;
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const reply = (text) => i.editReply({ embeds: [card('🎫 Destek', text)] });
  if (opening.has(user.id)) return reply('Biletin zaten açılıyor.');
  const existing = findTicket(guild, user.id);
  if (existing) return reply(`Zaten açık bir biletin var: ${existing}`);
  if (guild.channels.cache.get(TICKET_KATEGORI_ID)?.type !== ChannelType.GuildCategory) throw new Error('Ticket kategorisi bulunamadı.');

  const key = i.customId.split(':')[2];
  const type = TYPES[key];
  opening.add(user.id);
  try {
    const access = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks];
    const channel = await guild.channels.create({
      name: `${key}-${user.username}`.slice(0, 90),
      type: ChannelType.GuildText,
      parent: TICKET_KATEGORI_ID,
      topic: `ticket:${user.id}`,
      permissionOverwrites: [
        { id: guild.id, deny: [P.ViewChannel] },
        { id: user.id, allow: access },
        { id: client.user.id, allow: [...access, P.ManageChannels] },
        ...STAFF.filter((id) => guild.roles.cache.has(id)).map((id) => ({ id, allow: access })),
      ],
    });
    const subject = i.fields.getTextInputValue('konu');
    await channel.send({
      content: `${user} ||${STAFF.map((id) => `<@&${id}>`).join(' ')}||`,
      allowedMentions: { users: [user.id], roles: STAFF },
      embeds: [card(`${type.emoji} ${type.label}`, `Merhaba ${user}, yetkililerimiz en kısa sürede seninle ilgilenecek.\nBu sırada varsa ekran görüntülerini buraya ekleyebilirsin.`, 0xf97316)
        .addFields({ name: '📝 Konu', value: subject })
        .setThumbnail(user.displayAvatarURL({ size: 256 }))],
      components: [ticketButtons()],
    });
    await log(guild, '📂 Bilet açıldı', `${user} • ${channel}\nKategori: ${type.label}\nKonu: ${subject}`);
    await reply(`Biletin açıldı: ${channel}`);
  } finally {
    opening.delete(user.id);
  }
}

const askClose = (i) => i.reply({
  ...hidden('Bilet kapatılınca kanal silinir. Emin misin?'),
  components: [row(button('ticket:confirm', 'Evet, kapat', '✅', ButtonStyle.Danger))],
});

async function ticketCommand(i) {
  const sub = i.options.getSubcommand();
  if (sub === 'panel') {
    if (!isManager(i)) return i.reply(hidden('Paneli yalnızca yönetici rolündekiler gönderebilir.'));
    await i.channel.send(panelMessage(i.guild));
    return i.reply(hidden('Destek paneli bu kanala gönderildi.'));
  }
  if (sub === 'ekle' || sub === 'cikar') return changeMember(i);
  const owner = ownerOf(i.channel);
  if (!owner) return i.reply(hidden('Bu komut yalnızca bilet kanalında kullanılır.'));
  if (sub === 'ustlen') {
    if (!isStaff(i)) return i.reply(hidden('Bileti yalnızca yetkililer üstlenebilir.'));
    return i.reply({ embeds: [card('🙋 Bilet üstlenildi', `${i.user} seninle ilgilenecek.`, 0x2ecc71)] });
  }
  if (!isStaff(i) && i.user.id !== owner) return i.reply(hidden('Bu bileti kapatamazsın.'));
  return askClose(i);
}

async function voiceCommand(i) {
  if (!isManager(i)) return i.reply(hidden('Bu komutu yalnızca yönetici rolündekiler kullanabilir.'));
  if (i.commandName === 'sesten-cik') {
    const connection = getVoiceConnection(i.guildId);
    if (!connection) return i.reply(hidden('Bot seste değil.'));
    connection.destroy();
    return i.reply(hidden('👋 Sesten çıktım.'));
  }
  const channel = i.options.getChannel('kanal');
  if (!channel.joinable) return i.reply(hidden('O kanala bağlanma iznim yok.'));
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const connection = joinVoiceChannel({
    channelId: channel.id, guildId: i.guildId, adapterCreator: i.guild.voiceAdapterCreator, selfDeaf: true, selfMute: true,
  });
  if (!connection.listenerCount('error')) connection.on('error', (e) => console.error('Ses:', e.message));
  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
  } catch {
    if (connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy();
    throw new Error('Ses kanalına bağlanılamadı.');
  }
  return i.editReply({ embeds: [card('🔊 Ses', `${channel} kanalına katıldım.`)] });
}

async function handle(i) {
  if (i.isChatInputCommand() && i.commandName === 'ticket') return ticketCommand(i);
  if (i.isChatInputCommand() && ['sese-gir', 'sesten-cik'].includes(i.commandName)) return voiceCommand(i);
  if (i.isModalSubmit() && i.customId.startsWith('ticket:form:')) return openTicket(i);
  if (i.isStringSelectMenu() && i.customId === 'ticket:type') return i.showModal(ticketForm(i.values[0]));
  if (i.isUserSelectMenu() && ['ticket:adduser', 'ticket:removeuser'].includes(i.customId)) return changeMember(i);
  if (!i.isButton() || !i.customId.startsWith('ticket:')) return;

  const action = i.customId.split(':')[1];
  if (action === 'open') return i.showModal(ticketForm('oyun'));
  if (action === 'other') {
    const menu = new StringSelectMenuBuilder().setCustomId('ticket:type').setPlaceholder('Bir kategori seç')
      .addOptions(Object.entries(TYPES).filter(([key]) => key !== 'oyun').map(([value, t]) => ({ value, label: t.label, emoji: t.emoji })));
    return i.reply({ ...hidden('Hangi konuda destek istiyorsun?'), components: [row(menu)] });
  }

  const owner = ownerOf(i.channel);
  if (!owner) return i.reply(hidden('Bu bir bilet kanalı değil.'));
  if (action === 'claim') {
    if (!isStaff(i)) return i.reply(hidden('Bileti yalnızca yetkililer üstlenebilir.'));
    await i.update({ components: [ticketButtons(true)] });
    return i.followUp({ embeds: [card('🙋 Bilet üstlenildi', `${i.user} seninle ilgilenecek.`, 0x2ecc71)] });
  }
  if (action === 'add' || action === 'remove') {
    if (!isStaff(i)) return i.reply(hidden('Bunu yalnızca yetkililer yapabilir.'));
    const menu = new UserSelectMenuBuilder().setCustomId(`ticket:${action}user`).setPlaceholder('Bir kişi seç');
    return i.reply({ ...hidden(action === 'add' ? 'Bilete kimi ekleyeceksin?' : 'Biletten kimi çıkaracaksın?'), components: [row(menu)] });
  }
  if (!isStaff(i) && i.user.id !== owner) return i.reply(hidden('Bu bileti kapatamazsın.'));
  if (action === 'close') return askClose(i);
  if (action === 'confirm') {
    await i.update({ embeds: [card('🔒 Kapatılıyor', 'Kanal 5 saniye içinde silinecek.', 0xe74c3c)], components: [] });
    await log(i.guild, '🔒 Bilet kapatıldı', `#${i.channel.name}\nAçan: <@${owner}>\nKapatan: ${i.user}`);
    setTimeout(() => i.channel.delete().catch((e) => console.error('Kanal silinemedi:', e.message)), 5000);
  }
}

client.on(Events.InteractionCreate, async (i) => {
  if (!i.inCachedGuild()) return;
  try {
    await handle(i);
  } catch (error) {
    console.error('Hata:', error.message);
    const payload = hidden(`❌ ${error.message}`);
    await (i.deferred || i.replied ? i.followUp(payload) : i.reply(payload)).catch(() => {});
  }
});

client.once(Events.ClientReady, async () => {
  const person = (o) => o.setName('kisi').setDescription('Üye').setRequired(true);
  const command = new SlashCommandBuilder().setName('ticket').setDescription('Destek bileti komutları').setContexts(0)
    .addSubcommand((c) => c.setName('panel').setDescription('Destek panelini bu kanala gönder'))
    .addSubcommand((c) => c.setName('kapat').setDescription('Bu bileti kapat'))
    .addSubcommand((c) => c.setName('ustlen').setDescription('Bu bileti üstlen'))
    .addSubcommand((c) => c.setName('ekle').setDescription('Bilete kişi ekle').addUserOption(person))
    .addSubcommand((c) => c.setName('cikar').setDescription('Biletten kişi çıkar').addUserOption(person));
  const voice = [['sese-gir', 'Botu seçtiğin ses kanalına sok'], ['sesten-cik', 'Botu sesten çıkar']]
    .map(([name, text]) => new SlashCommandBuilder().setName(name).setDescription(text).setContexts(0));
  voice[0].addChannelOption((o) => o.setName('kanal').setDescription('Ses kanalı').setRequired(true)
    .addChannelTypes(ChannelType.GuildVoice));
  await client.application.commands.set([command, ...voice].map((c) => c.toJSON()), GUILD_ID || undefined).catch((e) => console.error(e.message));
  console.log(`${client.user.tag} hazır`);
});
process.on('unhandledRejection', (e) => console.error(e));
client.login(TOKEN);
