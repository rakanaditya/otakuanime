// api/anime.js - Otakudesu Scraper Aggregator + Jikan MAL Auto-Fallback
const OTAKU_SOURCES = [
  'https://wajik-anime-api.vercel.app/otakudesu',
  'https://otakudesu-unofficial-api.vercel.app/v1',
  'https://api.consumet.org/anime/gogoanime',
  'https://otakudesu-unofficial-api.vercel.app/v1'
];

async function fetchJsonWithFallback(urls, timeoutMs = 7000) {
  for (const url of urls) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        if (data) return data;
      }
    } catch (_) {
      // Lanjut ke mirror API berikutnya
    }
  }
  return null;
}

function normalizeAnimeList(rawList, defaultStatus = 'Ongoing') {
  if (!Array.isArray(rawList)) return [];
  return rawList.map((item) => ({
    title: item.title || item.name || 'Judul Anime',
    slug: item.animeId || item.slug || item.id || '',
    poster: item.poster || item.thumb || item.image || '',
    episode: item.episodes || item.current_episode || item.total_episode || defaultStatus,
    releaseDay: item.releaseDay || item.release_day || item.last_release_date || defaultStatus,
    score: item.score || item.rating || 'N/A'
  }));
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const { type = 'ongoing', q = '', slug = '', ep = '', title = '' } = req.query;

  try {
    // 1. ONGOING ANIME
    if (type === 'ongoing') {
      const data = await fetchJsonWithFallback([
        `${OTAKU_SOURCES[0]}/ongoing`,
        `${OTAKU_SOURCES[1]}/ongoing-anime/1`
      ]);
      const rawList = data?.data?.animeList || data?.data || [];
      let list = normalizeAnimeList(rawList, 'Ongoing');

      // Fallback ke Jikan Season Now jika mirror Otakudesu sedang down
      if (list.length === 0) {
        const jikan = await fetchJsonWithFallback(['https://api.jikan.moe/v4/seasons/now?limit=16']);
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
      const data = await fetchJsonWithFallback([
        `${OTAKU_SOURCES[0]}/completed`,
        `${OTAKU_SOURCES[1]}/complete-anime/1`
      ]);
      const rawList = data?.data?.animeList || data?.data || [];
      let list = normalizeAnimeList(rawList, 'Completed');

      // Fallback ke Jikan Top Anime jika mirror Otakudesu down
      if (list.length === 0) {
        const jikan = await fetchJsonWithFallback(['https://api.jikan.moe/v4/top/anime?filter=airing&limit=16']);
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
      const data = await fetchJsonWithFallback([
        `${OTAKU_SOURCES[0]}/schedule`,
        `${OTAKU_SOURCES[1]}/schedule`
      ]);

      const rawDays = data?.data?.days || data?.data || [];
      let schedule = [];

      if (Array.isArray(rawDays) && rawDays.length > 0) {
        schedule = rawDays.map((d) => ({
          day: d.day || d.nama_hari || 'Hari',
          animeList: normalizeAnimeList(d.animeList || d.anime_list || [], 'Jadwal')
        }));
      } else {
        // Fallback ke Jikan Schedules API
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
      const data = await fetchJsonWithFallback([
        `${OTAKU_SOURCES[0]}/search?q=${encodeURIComponent(q)}`,
        `${OTAKU_SOURCES[1]}/search/${encodeURIComponent(q)}`
      ]);
      const rawList = data?.data?.animeList || data?.data || [];
      let list = normalizeAnimeList(rawList, 'Sub Indo');

      if (list.length === 0) {
        const jikan = await fetchJsonWithFallback([`https://api.jikan.moe/v4/anime?q=${encodeURIComponent(q)}&limit=16`]);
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

    // 5. DETAIL ANIME (TOTAL EPS + SINOPSIS + EPISODE LIST + AUTO-FALLBACK API)
    if (type === 'detail' && slug) {
      let detail = {};
      if (!slug.startsWith('mal-')) {
        const data = await fetchJsonWithFallback([
          `${OTAKU_SOURCES[0]}/anime/${encodeURIComponent(slug)}`,
          `${OTAKU_SOURCES[1]}/anime/${encodeURIComponent(slug)}`
        ]);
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

      // Jika sinopsis atau total episode tidak ada di API pertama, beralih ke Jikan API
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

    // 6. STREAMING EPISODE
    if (type === 'episode' && ep) {
      const data = await fetchJsonWithFallback([
        `${OTAKU_SOURCES[0]}/episode/${encodeURIComponent(ep)}`,
        `${OTAKU_SOURCES[1]}/episode/${encodeURIComponent(ep)}`
      ]);

      const epData = data?.data || {};
      return res.status(200).json({
        success: true,
        data: {
          title: epData.title || ep,
          streamUrl: epData.defaultStreamingUrl || epData.stream_url || ''
        }
      });
    }

    return res.status(400).json({ success: false, error: 'Parameter tidak valid.' });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
}
