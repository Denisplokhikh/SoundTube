package com.example.localplayer.ui

import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.QueueMusic
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.LibraryMusic
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.example.localplayer.R
import com.example.localplayer.ui.components.ArtworkBackdrop
import com.example.localplayer.ui.components.glassSurface
import com.example.localplayer.ui.navigation.Routes
import com.example.localplayer.ui.player.ExpandablePlayerHost
import com.example.localplayer.ui.player.MiniPlayerHeight
import com.example.localplayer.ui.player.PlayerViewModel
import com.example.localplayer.ui.player.rememberExpandablePlayerState
import com.example.localplayer.ui.screens.downloads.DownloadsScreen
import com.example.localplayer.ui.screens.playlists.PlaylistDetailScreen
import com.example.localplayer.ui.screens.playlists.PlaylistsScreen
import com.example.localplayer.ui.screens.settings.SettingsScreen
import com.example.localplayer.ui.screens.tracks.TracksScreen
import com.example.localplayer.ui.theme.SoundTubeTheme
import dev.chrisbanes.haze.HazeState
import dev.chrisbanes.haze.haze
import kotlin.math.roundToInt

private data class Tab(
    val route: String,
    val labelRes: Int,
    val icon: ImageVector,
)

/**
 * Три вкладки нижнего бара — как три пункта навигации десктопного SoundTube.
 * Настройки живут отдельным экраном за шестерёнкой в шапке, чтобы не плодить
 * четвёртую вкладку, которой нет на ПК.
 */
private val tabs = listOf(
    Tab(Routes.TRACKS, R.string.library, Icons.Rounded.LibraryMusic),
    Tab(Routes.DOWNLOADS, R.string.downloads, Icons.Rounded.Download),
    Tab(Routes.PLAYLISTS, R.string.playlists, Icons.AutoMirrored.Rounded.QueueMusic),
)

/**
 * Экран приложения целиком: три вкладки, выезжающий плеер над нижней навигацией
 * и полноэкранные маршруты поверх (плейлист, настройки).
 *
 * Плеер один на всё приложение (через [PlayerViewModel]), поэтому он продолжает играть
 * при переключении вкладок и сворачивании.
 *
 * Мини-плеер и полноэкранный плеер — один слой ([ExpandablePlayerHost]) с общим
 * `AnchoredDraggableState`: контейнер едет за пальцем, обложка и тексты морфятся
 * по нормализованному прогрессу, а нижняя навигация уезжает вниз пропорционально
 * этому же прогрессу.
 *
 * @param startDestination вкладка, с которой начинаем: по умолчанию треки,
 *   в debug-сборке её можно задать через intent (тапы по экрану MIUI блокирует).
 */
@Composable
fun SoundTubeApp(
    modifier: Modifier = Modifier,
    startDestination: String = Routes.TRACKS,
    navController: NavHostController = rememberNavController(),
    playerViewModel: PlayerViewModel = hiltViewModel(),
) {
    val player by playerViewModel.state.collectAsStateWithLifecycle()
    // Позицию забираем как State, но в этом композабле её не читаем: значение
    // прочитают только тайминги мини-плеера, и перерисовываться будут лишь они.
    val positionMs = playerViewModel.positionMs.collectAsStateWithLifecycle()
    val backStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = backStackEntry?.destination?.route
    val showChrome = currentRoute == null || tabs.any { it.isSelected(currentRoute) }

    val playerState = rememberExpandablePlayerState()
    val density = LocalDensity.current
    val miniHeight = MiniPlayerHeight + 24.dp * (density.fontScale - 1f).coerceAtLeast(0f)

    // Высота панели навигации нужна якорям плеера: свёрнутый контейнер стоит ровно
    // над ней. До первого измерения берём оценку по системному отступу, чтобы
    // не было прыжка при первом кадре.
    var navBarHeightPx by remember { mutableIntStateOf(0) }
    val systemBarsBottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    val estimatedNavHeight = systemBarsBottom + 60.dp
    val backdrop = remember {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) HazeState() else null
    }

    val openSettings: () -> Unit = {
        navController.navigate(Routes.SETTINGS) { launchSingleTop = true }
    }

    BoxWithConstraints(modifier = modifier.fillMaxSize().background(SoundTubeTheme.colors.background)) {
        val screenHeightPx = constraints.maxHeight.toFloat()
        val miniHeightPx = with(density) { miniHeight.toPx() }

        val navHeight = if (navBarHeightPx > 0) {
            with(density) { navBarHeightPx.toDp() }
        } else {
            estimatedNavHeight
        }
        val navHeightPx = with(density) { navHeight.toPx() }
        // Путь контейнера: от «над навигацией видна только плашка» до «весь экран».
        val collapsedOffsetPx = (screenHeightPx - miniHeightPx - navHeightPx).coerceAtLeast(0f)
        LaunchedEffect(collapsedOffsetPx) {
            playerState.updateAnchors(collapsedOffsetPx)
        }

        val progress: () -> Float = { playerState.expandProgress() }
        val showPlayer = player.hasTrack && showChrome

        // Запас в конце списка позволяет прокрутить последнюю строку выше панелей.
        val miniReserve by animateDpAsState(
            targetValue = if (showPlayer) miniHeight else 0.dp,
            animationSpec = spring(
                dampingRatio = Spring.DampingRatioNoBouncy,
                stiffness = Spring.StiffnessMediumLow,
            ),
            label = "miniPlayerReserve",
        )

        // Плеер, свернувшись (трек кончился или мы ушли на служебный экран),
        // не должен оставаться «раскрытым» при следующем возвращении.
        LaunchedEffect(showChrome, player.hasTrack) {
            if (!showChrome || !player.hasTrack) playerState.collapse()
        }

        val bottomContentPadding = navHeight + miniReserve

        Box(
            modifier = Modifier.fillMaxSize().then(
                if (showChrome && backdrop != null) Modifier.haze(backdrop) else Modifier,
            ),
        ) {
            if (showChrome) {
                ArtworkBackdrop(player.artworkUri, Modifier.matchParentSize())
            }

            NavHost(
                navController = navController,
                startDestination = startDestination,
                modifier = Modifier.fillMaxSize(),
                // Мгновенные переходы сохраняют один источник размытия при смене вкладки.
                enterTransition = { EnterTransition.None },
                exitTransition = { ExitTransition.None },
                popEnterTransition = { EnterTransition.None },
                popExitTransition = { ExitTransition.None },
            ) {
                composable(Routes.TRACKS) {
                    TracksScreen(
                        bottomContentPadding = bottomContentPadding,
                        onOpenDownloads = { navController.switchTab(Routes.DOWNLOADS) },
                        onOpenSettings = openSettings,
                        playerViewModel = playerViewModel,
                    )
                }

                composable(Routes.PLAYLISTS) {
                    PlaylistsScreen(
                        bottomContentPadding = bottomContentPadding,
                        onOpenPlaylist = { playlistId ->
                            navController.navigate(Routes.playlistDetail(playlistId))
                        },
                        onOpenSettings = openSettings,
                    )
                }

                composable(Routes.DOWNLOADS) {
                    DownloadsScreen(
                        bottomContentPadding = bottomContentPadding,
                        onOpenSettings = openSettings,
                        playerViewModel = playerViewModel,
                    )
                }

                composable(Routes.SETTINGS) {
                    SettingsScreen(onBack = { navController.popBackStack() })
                }

                composable(
                    route = Routes.PLAYLIST_DETAIL,
                    arguments = listOf(
                        navArgument(Routes.ARG_PLAYLIST_ID) { type = NavType.StringType },
                    ),
                ) {
                    PlaylistDetailScreen(
                        onBack = { navController.popBackStack() },
                        playerViewModel = playerViewModel,
                    )
                }
            }
        }

        // Единый контейнер плеера появляется снизу, когда включается первый трек:
        // slideInVertically + fadeIn на пружине. Смещение внутри контейнера —
        // AnchoredDraggable, поэтому свайп вверх раскрывает его на весь экран.
        AnimatedVisibility(
            visible = showPlayer,
            enter = slideInVertically(
                animationSpec = spring(
                    dampingRatio = Spring.DampingRatioNoBouncy,
                    stiffness = Spring.StiffnessMediumLow,
                ),
                initialOffsetY = { (miniHeightPx + navHeightPx).roundToInt() },
            ) + fadeIn(
                animationSpec = spring(
                    dampingRatio = Spring.DampingRatioNoBouncy,
                    stiffness = Spring.StiffnessMediumLow,
                ),
            ),
            exit = slideOutVertically(
                animationSpec = spring(
                    dampingRatio = Spring.DampingRatioNoBouncy,
                    stiffness = Spring.StiffnessMediumLow,
                ),
                targetOffsetY = { it },
            ) + fadeOut(
                animationSpec = spring(
                    dampingRatio = Spring.DampingRatioNoBouncy,
                    stiffness = Spring.StiffnessMediumLow,
                ),
            ),
            modifier = Modifier.fillMaxSize(),
        ) {
            ExpandablePlayerHost(
                playerState = playerState,
                backdrop = backdrop,
                miniHeight = miniHeight,
                playerViewModel = playerViewModel,
                positionMs = { positionMs.value },
                modifier = Modifier.fillMaxSize(),
            )
        }

        // Нижняя навигация рисуется поверх плеера и уезжает вниз ровно настолько,
        // насколько раскрыт плеер. Читаем прогресс в graphicsLayer — без рекомпозиции.
        if (showChrome) {
            SoundTubeBottomBar(
                currentRoute = currentRoute,
                backdrop = backdrop,
                onSelect = { route ->
                    if (route != currentRoute) navController.switchTab(route)
                },
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .onSizeChanged { navBarHeightPx = it.height }
                    .graphicsLayer { translationY = progress() * size.height },
            )
        }

        // Пока плеер раскрыт, системный back возвращает его в мини-плеер,
        // а не уводит со вкладки под ним.
        BackHandler(enabled = playerState.isExpanded, onBack = playerState::collapse)
    }
}

@Composable
private fun SoundTubeBottomBar(
    currentRoute: String?,
    backdrop: HazeState?,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = SoundTubeTheme.colors

    Column(
        modifier = modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 6.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .glassSurface(RoundedCornerShape(24.dp), colors.playerSurface, backdrop = backdrop)
                .selectableGroup()
                .padding(horizontal = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            tabs.forEach { tab ->
                val selected = tab.isSelected(currentRoute)
                val contentColor = if (selected) colors.primary else colors.textSecondary

                Column(
                    modifier = Modifier
                        .weight(1f)
                        .then(
                            if (selected) {
                                Modifier.glassSurface(RoundedCornerShape(19.dp), colors.navActive)
                            } else {
                                Modifier
                            },
                        )
                        .heightIn(min = 48.dp)
                        .selectable(selected = selected, role = Role.Tab) { onSelect(tab.route) }
                        .padding(horizontal = 2.dp, vertical = 2.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(1.dp, Alignment.CenterVertically),
                ) {
                    Icon(
                        imageVector = tab.icon,
                        contentDescription = null,
                        tint = contentColor,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        text = stringResource(tab.labelRes),
                        style = MaterialTheme.typography.labelSmall,
                        color = contentColor,
                        textAlign = TextAlign.Center,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

/** Вкладка «Плейлисты» остаётся выбранной и внутри конкретного плейлиста. */
private fun Tab.isSelected(currentRoute: String?): Boolean = when (route) {
    Routes.PLAYLISTS -> currentRoute == Routes.PLAYLISTS || currentRoute == Routes.PLAYLIST_DETAIL
    else -> currentRoute == route
}

/** Переключение вкладки без накопления копий экрана в back stack. */
private fun NavHostController.switchTab(route: String) {
    navigate(route) {
        popUpTo(graph.findStartDestination().id) { saveState = true }
        launchSingleTop = true
        restoreState = true
    }
}
