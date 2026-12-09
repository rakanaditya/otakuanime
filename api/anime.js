// api/anime.js - Otakudesu Multi-Mirror Scraper + Auto-Resolve Streaming + Jikan Fallback
const OTAKU_SOURCES = [
  'https://wajik-anime-api.vercel.app/otakudesu',
  'https://api.sansekai.my.id/api/anime/otakudesu',
  'https://otakudesu-unofficial-api.rzkfyn.xyz/api/v1'
];

async function fetchJsonWithFallback(urls, timeoutMs = 6500) {
  for (const url of urls) {
    if (!url || url.startsWith('undefined')) continue;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          'Accept': 'application/json'
        }
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        if (data && (data.data || Array.isArray(data))) return data;
      }
    } catch (_) {
      // Lanjut ke mirror API berikutnya
    }
  }
  return null;
}

function extractArray(payload) {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload.data?.animeList)) return payload.data.animeList;
  if (Array.isArray(payload.data?.ongoing?.animeList)) return payload.data.ongoing.animeList;
  if (Array.isArray(payload.data?.completed?.animeList)) return payload.data.completed.animeList;
  if (Array.isArray(payload.data)) return payload.data;
  if (Array.isArray(payload.animeList)) return payload.animeList;
  return [];
}

function normalizeAnimeList(rawList, defaultStatus = 'Ongoing') {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter((item) => item && (item.title || item.name))
    .map((item) => ({
      title: item.title || item.name || 'Judul Anime',
      slug: item.animeId || item.slug || item.id || '',
      poster: item.poster || item.thumb || item.image || '',
      episode: item.episodes
        ? (String(item.episodes).includes('Eps') ? item.episodes : `${item.episodes} Eps`)
        : (item.current_episode || item.total_episode || defaultStatus),
      releaseDay: item.releaseDay || item.release_day || item.lastReleaseDate || item.last_release_date || defaultStatus,
      score: item.score || item.rating || 'N/A'
    }));
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const { type = 'ongoing', q = '', slug = '', ep = '', serverId = '', title = '', page = '1' } = req.query;
  const p = encodeURIComponent(page);

  try {
    // 1. ONGOING ANIME
    if (type === 'ongoing') {
      const urls = [
        ...OTAKU_SOURCES.map((base) => `${base}/ongoing?page=${p}`),
        `${OTAKU_SOURCES[0]}/home`,
        `${OTAKU_SOURCES[2]}/ongoing-anime/${p}`
      ];
      const data = await fetchJsonWithFallback(urls);
      let list = normalizeAnimeList(extractArray(data), 'Ongoing');

      if (list.length === 0) {
        const jikan = await fetchJsonWithFallback([`https://api.jikan.moe/v4/seasons/now?page=${p}&limit=16`]);
        list = (jikan?.data || []).map((a) => ({
          title: a.title,
          slug: `mal-${a.mal_id}`,
          poster: a.images?.jpg?.large_image_url || a.images?.jpg?.image_url || '',
          episode: a.episodes ? `${a.episodes} Eps` : 'Ongoing',
          releaseDay: a.broadcast?.day || 'Mingguan',
          score: a.score || 'N/A'
        }));
      }

      return res.status(200).json({ success: true, data: list });
    }

    // 2. COMPLETED ANIME
    if (type === 'completed') {
      const urls = [
        ...OTAKU_SOURCES.map((base) => `${base}/completed?page=${p}`),
        `${OTAKU_SOURCES[2]}/complete-anime/${p}`
      ];
      const data = await fetchJsonWithFallback(urls);
      let list = normalizeAnimeList(extractArray(data), 'Completed');

      if (list.length === 0) {
        const jikan = await fetchJsonWithFallback([`https://api.jikan.moe/v4/top/anime?filter=bypopularity&page=${p}&limit=16`]);
        list = (jikan?.data || []).map((a) => ({
          title: a.title,
          slug: `mal-${a.mal_id}`,
          poster: a.images?.jpg?.large_image_url || '',
          episode: a.episodes ? `${a.episodes} Eps (Tamat)` : 'Completed',
          releaseDay: a.year ? `Tahun ${a.year}` : 'Completed',
          score: a.score || 'N/A'
        }));
      }

      return res.status(200).json({ success: true, data: list });
    }

    // 3. JADWAL RELEASE PER HARI
    if (type === 'schedule') {
      const urls = OTAKU_SOURCES.map((base) => `${base}/schedule`);
      const data = await fetchJsonWithFallback(urls);

      const rawDays = data?.data?.days || data?.days || (Array.isArray(data?.data) ? data.data : []);
      let schedule = [];

      if (Array.isArray(rawDays) && rawDays.length > 0) {
        schedule = rawDays
          .map((d) => ({
            day: d.day || d.nama_hari || 'Hari',
            animeList: normalizeAnimeList(d.animeList || d.anime_list || [], 'Jadwal')
          }))
          .filter((d) => d.animeList.length > 0);
      }

      if (schedule.length === 0) {
        const jikanSched = await fetchJsonWithFallback(['https://api.jikan.moe/v4/schedules?limit=24']);
        const grouped = {};
        const dayMap = {
          Mondays: 'Senin',
          Tuesdays: 'Selasa',
          Wednesdays: 'Rabu',
          Thursdays: 'Kamis',
          Fridays: 'Jumat',
          Saturdays: 'Sabtu',
          Sundays: 'Minggu'
        };
        (jikanSched?.data || []).forEach((a) => {
          const dayName = dayMap[a.broadcast?.day] || a.broadcast?.day || 'Lainnya';
          if (!grouped[dayName]) grouped[dayName] = [];
          grouped[dayName].push({
            title: a.title,
            slug: `mal-${a.mal_id}`,
            poster: a.images?.jpg?.large_image_url || '',
            episode: a.episodes ? `${a.episodes} Eps` : 'Ongoing',
            releaseDay: a.broadcast?.time ? `${a.broadcast.time} JST` : dayName,
            score: a.score || 'N/A'
          });
        });
        schedule = Object.entries(grouped).map(([day, animeList]) => ({ day, animeList }));
      }

      return res.status(200).json({ success: true, data: schedule });
    }

    // 4. PENCARIAN ANIME
    if (type === 'search') {
      const encodedQ = encodeURIComponent(q);
      const urls = [
        ...OTAKU_SOURCES.map((base) => `${base}/search?q=${encodedQ}`),
        `${OTAKU_SOURCES[2]}/search/${encodedQ}`
      ];
      const data = await fetchJsonWithFallback(urls);
      let list = normalizeAnimeList(extractArray(data), 'Sub Indo');

      if (list.length === 0) {
        const jikan = await fetchJsonWithFallback([`https://api.jikan.moe/v4/anime?q=${encodedQ}&limit=16`]);
        list = (jikan?.data || []).map((a) => ({
          title: a.title,
          slug: `mal-${a.mal_id}`,
          poster: a.images?.jpg?.large_image_url || '',
          episode: a.episodes ? `${a.episodes} Eps` : a.status || 'Anime',
          releaseDay: a.status || 'Sub Indo',
          score: a.score || 'N/A'
        }));
      }

      return res.status(200).json({ success: true, data: list });
    }

    // 5. DETAIL ANIME + AUTO-RESOLVE DAFTAR EPISODE STREAMING
    if (type === 'detail' && slug) {
      let detail = {};
      let resolvedSlug = slug;

      // Jika slug berasal dari MAL (mal-xxxx), cari dulu slug Otakudesu-nya berdasarkan judul
      if (slug.startsWith('mal-') && title) {
        const cleanTitle = title.replace(/\([^)]*\)/g, '').trim();
        const searchRes = await fetchJsonWithFallback(
          OTAKU_SOURCES.map((base) => `${base}/search?q=${encodeURIComponent(cleanTitle)}`)
        );
        const matched = extractArray(searchRes)[0];
        if (matched && (matched.animeId || matched.slug)) {
          resolvedSlug = matched.animeId || matched.slug;
        }
      }

      if (!resolvedSlug.startsWith('mal-')) {
        const encodedSlug = encodeURIComponent(resolvedSlug);
        const data = await fetchJsonWithFallback(
          OTAKU_SOURCES.map((base) => `${base}/anime/${encodedSlug}`)
        );
        detail = data?.data || {};
      }

      let synopsis = Array.isArray(detail.synopsis?.paragraphs)
        ? detail.synopsis.paragraphs.join('\n\n')
        : (typeof detail.synopsis === 'string' ? detail.synopsis.trim() : '');

      const episodes = (detail.episodeList || detail.episode_lists || []).map((e) => ({
        title: e.title || e.episode || 'Episode',
        slug: e.episodeId || e.slug || ''
      }));

      let totalEpisodes = detail.episodes || detail.total_episode || (episodes.length > 0 ? `${episodes.length} Episode` : '');
      let poster = detail.poster || detail.thumb || '';
      let score = detail.score || detail.rating || '';
      let status = detail.status || '';
      let studio = detail.studios || detail.studio || '';
      let finalTitle = detail.title || title || slug.replace(/-/g, ' ');

      if (!synopsis || !totalEpisodes || slug.startsWith('mal-')) {
        const searchName = slug.startsWith('mal-')
          ? null
          : (detail.title || title || slug.replace(/-/g, ' '));

        const jikanUrl = slug.startsWith('mal-')
          ? `https://api.jikan.moe/v4/anime/${slug.replace('mal-', '')}`
          : `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(searchName)}&limit=1`;

        const jikanRes = await fetchJsonWithFallback([jikanUrl]);
        const malItem = Array.isArray(jikanRes?.data) ? jikanRes.data[0] : jikanRes?.data;

        if (malItem) {
          if (!synopsis && malItem.synopsis) synopsis = malItem.synopsis;
          if (!totalEpisodes) {
            totalEpisodes = malItem.episodes ? `${malItem.episodes} Episode` : 'Ongoing (Belum diketahui)';
          }
          if (!poster) poster = malItem.images?.jpg?.large_image_url || '';
          if (!score) score = malItem.score || '-';
          if (!status) status = malItem.status || 'Ongoing';
          if (!studio && Array.isArray(malItem.studios) && malItem.studios[0]) {
            studio = malItem.studios[0].name;
          }
          if (!detail.title && malItem.title) finalTitle = malItem.title;
        }
      }

      return res.status(200).json({
        success: true,
        data: {
          title: finalTitle,
          slug: resolvedSlug,
          poster: poster || 'https://placehold.co/300x400?text=No+Poster',
          synopsis: synopsis || 'Sinopsis belum tersedia untuk judul anime ini.',
          totalEpisodes: totalEpisodes || 'Ongoing',
          score: score || '-',
          status: status || 'Ongoing',
          studio: studio || '-',
          episodes
        }
      });
    }

    // 6. RESOLVE SERVER STREAMING TERTENTU (/server/{serverId})
    if (type === 'server' && serverId) {
      const srvRes = await fetchJsonWithFallback(
        OTAKU_SOURCES.map((base) => `${base}/server/${encodeURIComponent(serverId)}`)
      );
      return res.status(200).json({
        success: true,
        data: {
          streamUrl: srvRes?.data?.url || srvRes?.url || ''
        }
      });
    }

    // 7. STREAMING EPISODE + DAFTAR PILIHAN MIRROR/RESOLUSI
    if (type === 'episode' && ep) {
      const encodedEp = encodeURIComponent(ep);
      const data = await fetchJsonWithFallback(
        OTAKU_SOURCES.map((base) => `${base}/episode/${encodedEp}`)
      );

      const epData = data?.data || {};
      let streamUrl = epData.defaultStreamingUrl || epData.stream_url || '';
      const servers = [];

      if (Array.isArray(epData.server?.qualities)) {
        for (const qItem of epData.server.qualities) {
          const qualityLabel = qItem.title || 'Auto';
          for (const srv of (qItem.serverList || [])) {
            if (srv?.serverId) {
              servers.push({
                label: `${srv.title || 'Server'} (${qualityLabel})`,
                serverId: srv.serverId
              });
            }
          }
        }
      }

      if (!streamUrl && servers.length > 0) {
        const srvRes = await fetchJsonWithFallback(
          OTAKU_SOURCES.map((base) => `${base}/server/${encodeURIComponent(servers[0].serverId)}`)
        );
        streamUrl = srvRes?.data?.url || srvRes?.url || '';
      }

      return res.status(200).json({
        success: true,
        data: {
          title: epData.title || ep,
          streamUrl,
          servers
        }
      });
    }

    return res.status(400).json({ success: false, error: 'Parameter tidak valid.' });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
}
