package com.example.localplayer.ui.screens.tracks

import android.os.Build
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Sort
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.LibraryMusic
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.SearchOff
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Shuffle
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.SubcomposeLayout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.localplayer.R
import com.example.localplayer.domain.model.Track
import com.example.localplayer.ui.components.AddToPlaylistDialog
import com.example.localplayer.ui.components.ConfirmDeleteTrackDialog
import com.example.localplayer.ui.components.EmptyState
import com.example.localplayer.ui.components.SoundTubeButton
import com.example.localplayer.ui.components.SoundTubeIconButton
import com.example.localplayer.ui.components.SoundTubeTopBar
import com.example.localplayer.ui.components.TrackRow
import com.example.localplayer.ui.components.formatFileSize
import com.example.localplayer.ui.components.glassSurface
import com.example.localplayer.ui.player.PlayerViewModel
import com.example.localplayer.ui.theme.SoundTubeTheme
import dev.chrisbanes.haze.HazeState
import dev.chrisbanes.haze.haze
import kotlinx.coroutines.delay

/**
 * Вкладка «Библиотека»: всё, что уже лежит на диске.
 *
 * Плеер один на всё приложение, поэтому нажатие на строку сразу ставит в очередь
 * текущий (возможно, отфильтрованный) список с выбранного места.
 */
@Composable
fun TracksScreen(
    onOpenDownloads: () -> Unit,
    onOpenSettings: () -> Unit,
    modifier: Modifier = Modifier,
    tracksViewModel: TracksViewModel = hiltViewModel(),
    playerViewModel: PlayerViewModel = hiltViewModel(),
    bottomContentPadding: Dp = 0.dp,
) {
    val colors = SoundTubeTheme.colors
    val ui by tracksViewModel.uiState.collectAsStateWithLifecycle()
    val player by playerViewModel.state.collectAsStateWithLifecycle()
    val action by tracksViewModel.action.collectAsStateWithLifecycle()
    val playlists by tracksViewModel.playlists.collectAsStateWithLifecycle()
    val message by tracksViewModel.message.collectAsStateWithLifecycle()
    var sortMenuOpen by remember { mutableStateOf(false) }
    var searchVisible by rememberSaveable { mutableStateOf(false) }

    val trackIds = remember(ui.tracks) { ui.tracks.map(Track::id) }

    val headerBackdrop = remember {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) HazeState() else null
    }

    SubcomposeLayout(modifier = modifier.fillMaxSize().imePadding()) { constraints ->
        val header = subcompose("libraryHeader") {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .glassSurface(
                        shape = RoundedCornerShape(bottomStart = 22.dp, bottomEnd = 22.dp),
                        fill = colors.playerSurface,
                        backdrop = headerBackdrop.takeIf { ui.tracks.isNotEmpty() },
                        refract = false,
                    )
                    .pointerInput(Unit) {
                        awaitEachGesture { awaitFirstDown(requireUnconsumed = false) }
                    }
                    .padding(bottom = 3.dp),
            ) {
                SoundTubeTopBar(
                    title = stringResource(R.string.library_title),
                    compact = true,
                    subtitle = when {
                        ui.totalCount == 0 -> stringResource(R.string.library_subtitle_local)
                        ui.isFiltering -> stringResource(
                            R.string.library_subtitle_filtering,
                            ui.tracks.size,
                            ui.totalCount,
                            stringResource(ui.sort.shortLabelRes),
                        )
                        ui.librarySize > 0L -> pluralStringResource(
                            R.plurals.tracks_count,
                            ui.totalCount,
                            ui.totalCount,
                        ) + " · " + ui.librarySize.formatFileSize()
                        else -> pluralStringResource(
                            R.plurals.tracks_count,
                            ui.totalCount,
                            ui.totalCount,
                        )
                    },
                    actions = {
                        SoundTubeIconButton(
                            icon = if (searchVisible) Icons.Rounded.Close else Icons.Rounded.Search,
                            contentDescription = if (searchVisible) {
                                stringResource(R.string.cd_close_search)
                            } else {
                                stringResource(R.string.cd_search)
                            },
                            size = 36.dp,
                            modifier = Modifier.minimumInteractiveComponentSize(),
                            onClick = {
                                searchVisible = !searchVisible
                                if (!searchVisible) tracksViewModel.clearQuery()
                            },
                        )
                        SoundTubeIconButton(
                            icon = Icons.Rounded.Settings,
                            contentDescription = stringResource(R.string.cd_settings),
                            size = 36.dp,
                            modifier = Modifier.minimumInteractiveComponentSize(),
                            onClick = onOpenSettings,
                        )
                    },
                )

                message?.let { note ->
                    LibraryNotice(
                        text = note.text,
                        isError = note.isError,
                        onDismiss = tracksViewModel::clearMessage,
                    )
                }

                if (searchVisible) {
                    OutlinedTextField(
                        value = ui.query,
                        onValueChange = tracksViewModel::setQuery,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 4.dp),
                        placeholder = { Text(stringResource(R.string.search_placeholder)) },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Rounded.Search,
                                contentDescription = null,
                                tint = colors.textSecondary,
                                modifier = Modifier.size(18.dp),
                            )
                        },
                        trailingIcon = {
                            if (ui.query.isNotEmpty()) {
                                Icon(
                                    imageVector = Icons.Rounded.Close,
                                    contentDescription = stringResource(R.string.cd_clear),
                                    tint = colors.textSecondary,
                                    modifier = Modifier
                                        .size(18.dp)
                                        .clickable(onClick = tracksViewModel::clearQuery),
                                )
                            }
                        },
                        singleLine = true,
                        shape = RoundedCornerShape(50),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedContainerColor = colors.surfaceInput,
                            unfocusedContainerColor = colors.surfaceInput,
                            focusedBorderColor = colors.primary,
                            unfocusedBorderColor = colors.border,
                            cursorColor = colors.primary,
                            focusedTextColor = colors.textPrimary,
                            unfocusedTextColor = colors.textPrimary,
                            focusedPlaceholderColor = colors.textSecondary,
                            unfocusedPlaceholderColor = colors.textSecondary,
                        ),
                    )
                }

                if (ui.tracks.isNotEmpty()) {
                    BoxWithConstraints {
                        val showSortLabel = maxWidth >= 360.dp && LocalDensity.current.fontScale <= 1.15f
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(start = 16.dp, end = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            SoundTubeButton(
                                text = stringResource(R.string.action_play_all),
                                icon = Icons.Rounded.PlayArrow,
                                compact = true,
                                minHeight = 36.dp,
                                modifier = Modifier.minimumInteractiveComponentSize(),
                                onClick = { playerViewModel.play(trackIds) },
                            )

                            Spacer(Modifier.weight(1f))

                            Box {
                                val sortDescription = stringResource(
                                    R.string.cd_sort,
                                    stringResource(ui.sort.menuLabelRes),
                                )
                                if (showSortLabel) {
                                    SoundTubeButton(
                                        text = stringResource(ui.sort.shortLabelRes),
                                        icon = Icons.AutoMirrored.Rounded.Sort,
                                        primary = false,
                                        compact = true,
                                        minHeight = 36.dp,
                                        modifier = Modifier
                                            .minimumInteractiveComponentSize()
                                            .semantics { contentDescription = sortDescription },
                                        onClick = { sortMenuOpen = true },
                                    )
                                } else {
                                    SoundTubeIconButton(
                                        icon = Icons.AutoMirrored.Rounded.Sort,
                                        contentDescription = sortDescription,
                                        size = 36.dp,
                                        modifier = Modifier.minimumInteractiveComponentSize(),
                                        onClick = { sortMenuOpen = true },
                                    )
                                }
                                DropdownMenu(
                                    expanded = sortMenuOpen,
                                    onDismissRequest = { sortMenuOpen = false },
                                ) {
                                    TrackSort.entries.forEach { order ->
                                        val selected = order == ui.sort
                                        DropdownMenuItem(
                                            text = { Text(stringResource(order.menuLabelRes)) },
                                            trailingIcon = if (selected) {
                                                { Icon(Icons.Rounded.Check, contentDescription = null) }
                                            } else {
                                                null
                                            },
                                            modifier = Modifier.semantics {
                                                this.selected = selected
                                            },
                                            onClick = {
                                                tracksViewModel.setSort(order)
                                                sortMenuOpen = false
                                            },
                                        )
                                    }
                                }
                            }

                            SoundTubeIconButton(
                                icon = Icons.Rounded.Shuffle,
                                contentDescription = stringResource(R.string.shuffle),
                                stateLabel = stringResource(
                                    if (player.shuffle) R.string.cd_shuffle_on else R.string.cd_shuffle_off,
                                ),
                                active = player.shuffle,
                                size = 36.dp,
                                modifier = Modifier.minimumInteractiveComponentSize(),
                                tint = if (player.shuffle) colors.primary else colors.textSecondary,
                                onClick = playerViewModel::toggleShuffle,
                            )
                        }
                    }
                }
            }
        }.single().measure(constraints.copy(minHeight = 0))
        val headerHeight = header.height.toDp()
        val content = subcompose("libraryContent") {
            when {
                ui.totalCount == 0 -> EmptyState(
                    icon = Icons.Rounded.LibraryMusic,
                    title = stringResource(R.string.empty_library_title),
                    message = stringResource(R.string.empty_library_message),
                    modifier = Modifier.fillMaxSize().padding(top = headerHeight, bottom = bottomContentPadding),
                    action = {
                        SoundTubeButton(
                            text = stringResource(R.string.action_open_downloads),
                            onClick = onOpenDownloads,
                        )
                    },
                )

                ui.tracks.isEmpty() -> EmptyState(
                    icon = Icons.Rounded.SearchOff,
                    title = stringResource(R.string.empty_search_title),
                    message = stringResource(R.string.empty_search_message, ui.query.trim()),
                    modifier = Modifier.fillMaxSize().padding(top = headerHeight, bottom = bottomContentPadding),
                    action = {
                        SoundTubeButton(
                            text = stringResource(R.string.action_reset_search),
                            primary = false,
                            onClick = tracksViewModel::clearQuery,
                        )
                    },
                )

                else -> LazyColumn(
                    modifier = Modifier.fillMaxSize().then(
                        if (headerBackdrop != null) Modifier.haze(headerBackdrop) else Modifier,
                    ),
                    contentPadding = PaddingValues(
                        top = headerHeight,
                        bottom = 16.dp + bottomContentPadding,
                    ),
                ) {
                    itemsIndexed(ui.tracks, key = { _, track -> track.id }) { index, track ->
                        TrackRow(
                            track = track,
                            isCurrent = track.id == player.currentTrackId,
                            isPlaying = player.isPlaying,
                            onClick = { playerViewModel.play(trackIds, index) },
                            showDivider = index < ui.tracks.lastIndex,
                            onAddToPlaylist = { tracksViewModel.askAddToPlaylist(track) },
                            onDelete = { tracksViewModel.askDelete(track) },
                        )
                    }
                }
            }
        }.single().measure(Constraints.fixed(constraints.maxWidth, constraints.maxHeight))

        layout(constraints.maxWidth, constraints.maxHeight) {
            content.placeRelative(0, 0)
            header.placeRelative(0, 0)
        }
    }

    when (val current = action) {
        is TrackAction.Delete -> ConfirmDeleteTrackDialog(
            trackTitle = current.track.title,
            onDismiss = tracksViewModel::dismissAction,
            onConfirm = {
                // Сначала гасим плеер, если играет именно этот файл, потом стираем его.
                playerViewModel.onTrackDeleted(current.track.id)
                tracksViewModel.confirmDelete()
            },
        )

        is TrackAction.AddToPlaylist -> AddToPlaylistDialog(
            trackTitle = current.track.title,
            playlists = playlists,
            onDismiss = tracksViewModel::dismissAction,
            onPick = tracksViewModel::addToPlaylist,
            onCreate = tracksViewModel::createPlaylistAndAdd,
        )

        null -> Unit
    }
}

/** Подтверждение действия: строка под шапкой, гаснет сама через несколько секунд. */
@Composable
private fun LibraryNotice(text: String, isError: Boolean, onDismiss: () -> Unit) {
    val colors = SoundTubeTheme.colors

    LaunchedEffect(text) {
        delay(NOTICE_TIMEOUT_MS)
        onDismiss()
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelSmall,
            color = if (isError) colors.error else colors.statusGreen,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        Icon(
            imageVector = Icons.Rounded.Close,
            contentDescription = stringResource(R.string.cd_hide),
            tint = colors.textSecondary,
            modifier = Modifier
                .size(16.dp)
                .clickable(onClick = onDismiss),
        )
    }
}

private const val NOTICE_TIMEOUT_MS = 4_000L

private val TrackSort.shortLabelRes: Int
    get() = when (this) {
        TrackSort.ARTIST -> R.string.sort_short_artist
        TrackSort.TITLE -> R.string.sort_short_title
        TrackSort.RECENT -> R.string.sort_short_recent
    }

private val TrackSort.menuLabelRes: Int
    get() = when (this) {
        TrackSort.ARTIST -> R.string.sort_artist_ascending
        TrackSort.TITLE -> R.string.sort_title_ascending
        TrackSort.RECENT -> R.string.sort_recent
    }
